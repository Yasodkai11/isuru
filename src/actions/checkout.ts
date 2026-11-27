"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { checkoutSchema, CheckoutInput } from "@/schemas/checkout";
import { checkRateLimit } from "@/lib/rate-limit";

export interface CheckoutResult {
  success: boolean;
  orderId?: string;
  message?: string;
  errors?: Record<string, string[]>;
}

async function processOrderOnMother(input: {
  orderReference: string;
  fullName: string;
  email: string;
  phone: string;
  shippingAddress: string;
  city: string;
  country: string;
  notes: string;
  gemIds: string[];
  userId: string | null;
}): Promise<CheckoutResult> {
  const { withMotherTransaction } = await import("@/lib/site-db");

  try {
    await withMotherTransaction(async (client) => {
      const lock = await client.query<{
        id: string;
        name: string;
        variety: string;
        carat: string | number;
        price: string | number;
        currency: string;
        in_stock: boolean;
      }>(
        `SELECT id, name, variety, carat, price, currency, in_stock
         FROM gemstones
         WHERE id = ANY($1::uuid[])
         FOR UPDATE`,
        [input.gemIds],
      );

      if (lock.rows.length !== input.gemIds.length) {
        throw new Error(
          "One or more selected gemstones are no longer available in the vault.",
        );
      }
      if (lock.rows.some((g) => g.in_stock !== true)) {
        throw new Error(
          "One or more selected gemstones are no longer available in the vault.",
        );
      }

      const total = lock.rows.reduce((sum, g) => sum + Number(g.price), 0);

      await client.query(
        `INSERT INTO orders (
           id, user_id, customer_name, email, phone,
           shipping_address, city, country, total_amount,
           currency, status, notes
         ) VALUES (
           $1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, 'USD', 'pending_verification', $10
         )`,
        [
          input.orderReference,
          input.userId,
          input.fullName,
          input.email,
          input.phone,
          input.shippingAddress,
          input.city,
          input.country,
          total,
          input.notes,
        ],
      );

      if (input.userId) {
        await client.query(
          `INSERT INTO profiles (id, user_id, full_name, email, phone, shipping_address, city, country)
           VALUES ($1::uuid, $1::uuid, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (email) DO UPDATE
             SET user_id = COALESCE(profiles.user_id, EXCLUDED.user_id),
                 full_name = EXCLUDED.full_name,
                 phone = EXCLUDED.phone,
                 shipping_address = EXCLUDED.shipping_address,
                 city = EXCLUDED.city,
                 country = EXCLUDED.country,
                 updated_at = timezone('utc', now())`,
          [
            input.userId,
            input.fullName,
            input.email.toLowerCase(),
            input.phone,
            input.shippingAddress,
            input.city,
            input.country,
          ],
        );
      }

      for (const gem of lock.rows) {
        await client.query(
          `INSERT INTO order_items (
             order_id, gem_id, gem_name, variety, carat, price, currency
           ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7)`,
          [
            input.orderReference,
            gem.id,
            gem.name,
            gem.variety,
            gem.carat,
            gem.price,
            gem.currency || "USD",
          ],
        );
        await client.query(
          `UPDATE gemstones SET in_stock = false, updated_at = timezone('utc', now())
           WHERE id = $1::uuid`,
          [gem.id],
        );
      }
    });

    revalidatePath("/admin/orders");
    revalidatePath("/admin");
    revalidatePath("/gems");
    revalidatePath("/account");

    return {
      success: true,
      orderId: input.orderReference,
      message:
        "Your gemstone acquisition request has been securely registered. Our gemological concierge will contact you within 24 hours with flight/courier tracking and escrow details.",
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      message: msg.includes("no longer available")
        ? msg
        : "Unable to lock vault inventory for checkout. Please refresh or contact the concierge desk.",
    };
  }
}

export async function processOrderAction(data: CheckoutInput): Promise<CheckoutResult> {
  // 1. Rate Limiting Check
  const headerList = await headers();
  const clientIp =
    headerList.get("x-forwarded-for")?.split(",")[0].trim() ||
    headerList.get("x-real-ip") ||
    "client-session";

  const rateCheck = checkRateLimit(`checkout:${clientIp}`, {
    limit: 5,
    windowMs: 60 * 1000,
  });

  if (!rateCheck.success) {
    return {
      success: false,
      message: rateCheck.message || "Too many acquisition requests sent. Please pause a moment before retrying.",
    };
  }

  // 2. Zod Validation
  const parsed = checkoutSchema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      message: "Please complete all required shipping & acquisition fields.",
      errors: parsed.error.flatten().fieldErrors,
    };
  }

  const { fullName, email, phone, address, city, country, postalCode, specialInstructions, itemIds, paymentMethod } =
    parsed.data;

  // Collision-resistant order reference (e.g. ISU-M5K89A-7Z3P)
  const orderReference = `ISU-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

  const formattedNotes = [
    `Payment Method: ${paymentMethod}`,
    specialInstructions ? `Special Instructions: ${specialInstructions}` : null,
  ]
    .filter(Boolean)
    .join(" | ");

  const shippingAddress = `${address}${postalCode ? `, ${postalCode}` : ""}`;

  const { isMotherCanary } = await import("@/lib/site-db");
  if (isMotherCanary()) {
    let userId: string | null = null;
    try {
      const { isCustomerAuthConfigured, readCustomerSession } = await import(
        "@/lib/customer/session"
      );
      if (isCustomerAuthConfigured()) {
        const session = await readCustomerSession();
        if (session?.id) userId = session.id;
      }
    } catch {
      userId = null;
    }
    return processOrderOnMother({
      orderReference,
      fullName,
      email,
      phone,
      shippingAddress,
      city,
      country,
      notes: formattedNotes,
      gemIds: itemIds,
      userId,
    });
  }

  if (isSupabaseConfigured) {
    try {
      const supabase = await createClient();
      const { data: userAuth } = await supabase.auth.getUser();
      const userId = userAuth?.user?.id || null;

      // Execute atomic checkout stored procedure (locks rows, checks stock, creates order & items, decrements stock)
      const { error: rpcError } = await supabase.rpc("process_checkout_order", {
        p_order_id: orderReference,
        p_user_id: userId,
        p_customer_name: fullName,
        p_email: email,
        p_phone: phone,
        p_shipping_address: shippingAddress,
        p_city: city,
        p_country: country,
        p_notes: formattedNotes,
        p_gem_ids: itemIds,
      });

      if (rpcError) {
        console.error("Critical checkout RPC failure:", rpcError);
        return {
          success: false,
          message: rpcError.message?.includes("longer available")
            ? rpcError.message
            : "Unable to lock vault inventory for checkout. Please refresh or contact the concierge desk.",
        };
      }

      // Sync customer delivery profile details safely (without permitting client tier tampering)
      if (userId) {
        try {
          await supabase
            .from("profiles")
            .update({
              full_name: fullName,
              phone,
              shipping_address: address,
              city,
              country,
              postal_code: postalCode || null,
              updated_at: new Date().toISOString(),
            })
            .eq("user_id", userId);
        } catch (profileErr) {
          console.warn("Non-fatal profile sync note:", profileErr);
        }
      }

      return {
        success: true,
        orderId: orderReference,
        message:
          "Your gemstone acquisition request has been securely registered. Our gemological concierge will contact you within 24 hours with flight/courier tracking and escrow details.",
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `Acquisition service error: ${msg}. Please retry or contact the vault desk.`,
      };
    }
  }

  // Graceful offline fallback when Supabase is unconfigured
  return {
    success: true,
    orderId: orderReference,
    message: "Your acquisition request has been recorded (demo mode). Our concierge will be in touch shortly.",
  };
}
