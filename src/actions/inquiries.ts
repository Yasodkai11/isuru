"use server";

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { inquirySchema, InquiryInput } from "@/schemas/inquiry";
import { wholesaleSchema, WholesaleInput } from "@/schemas/wholesale";
import { checkRateLimit } from "@/lib/rate-limit";

export interface InquiryResult {
  success: boolean;
  message: string;
  errors?: Record<string, string[]>;
}

/**
 * Submits a customer or product inquiry to Supabase with Zod validation and rate limiting.
 */
export async function submitInquiryAction(data: InquiryInput): Promise<InquiryResult> {
  // 1. Rate Limiting Check
  const headerList = await headers();
  const clientIp =
    headerList.get("x-forwarded-for")?.split(",")[0].trim() ||
    headerList.get("x-real-ip") ||
    "client-session";

  const rateCheck = checkRateLimit(`inquiry:${clientIp}`, {
    limit: 5,
    windowMs: 60 * 1000,
  });

  if (!rateCheck.success) {
    return {
      success: false,
      message: rateCheck.message || "Too many inquiries sent. Please wait a moment before trying again.",
    };
  }

  // 2. Zod Validation
  const parsed = inquirySchema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      message: "Please ensure all required fields are correctly completed.",
      errors: parsed.error.flatten().fieldErrors,
    };
  }

  const { gemId, gemName, fullName, email, phone, country, message, preferredCurrency } = parsed.data;

  // 3. Save inquiry (mother when canary, else Supabase)
  try {
    const isUuid = Boolean(
      gemId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gemId)
    );

    const row = {
      gem_id: isUuid ? gemId : null,
      gem_name: gemName || null,
      full_name: fullName,
      email,
      phone: phone || null,
      country,
      message,
      preferred_currency: preferredCurrency,
      status: "pending",
    };

    const { isMotherCanary, dbInsert } = await import("@/lib/site-db");
    if (isMotherCanary()) {
      const { error } = await dbInsert("inquiries", [row]);
      if (error) {
        return {
          success: false,
          message: `Unable to submit inquiry: ${error.message}. Please try again.`,
        };
      }
    } else {
      const supabase = await createClient();
      const { error } = await supabase.from("inquiries").insert(row);
      if (error) {
        return {
          success: false,
          message: `Unable to submit inquiry: ${error.message}. Please try again.`,
        };
      }
    }

    return {
      success: true,
      message: "Your inquiry has been received. Our Master Gemologist will review your request and reply to you directly.",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      message: `Inquiry submission failed: ${msg}. Please reach out directly via concierge.`,
    };
  }
}

/**
 * Submits a B2B / Wholesale gemstone parcel inquiry to Supabase with Zod validation and rate limiting.
 */
export async function submitWholesaleInquiryAction(data: WholesaleInput): Promise<InquiryResult> {
  // 1. Rate Limiting Check
  const headerList = await headers();
  const clientIp =
    headerList.get("x-forwarded-for")?.split(",")[0].trim() ||
    headerList.get("x-real-ip") ||
    "client-session";

  const rateCheck = checkRateLimit(`wholesale:${clientIp}`, {
    limit: 5,
    windowMs: 60 * 1000,
  });

  if (!rateCheck.success) {
    return {
      success: false,
      message: rateCheck.message || "Too many wholesale requests sent. Please wait a moment before trying again.",
    };
  }

  // 2. Zod Validation
  const parsed = wholesaleSchema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      message: "Please complete all required wholesale atelier fields.",
      errors: parsed.error.flatten().fieldErrors,
    };
  }

  const { companyName, contactName, email, phone, country, parcelType, targetVolume, targetBudget, notes } =
    parsed.data;

  // 3. Save wholesale inquiry (mother when canary, else Supabase)
  try {
    const formattedMessage = [
      `[Wholesale Parcel Inquiry]`,
      `Company / Atelier: ${companyName}`,
      `Representative: ${contactName}`,
      `Parcel Type: ${parcelType}`,
      `Target Volume: ${targetVolume}`,
      `Target Budget: ${targetBudget || "Unspecified"}`,
      `Notes / Custom Cut: ${notes || "None provided"}`,
    ].join("\n");

    const row = {
      gem_id: null,
      gem_name: `Wholesale B2B: ${parcelType} (${targetVolume})`,
      full_name: `${contactName} (${companyName})`,
      email,
      phone,
      country,
      message: formattedMessage,
      preferred_currency: "USD",
      status: "pending",
    };

    const { isMotherCanary, dbInsert } = await import("@/lib/site-db");
    if (isMotherCanary()) {
      const { error } = await dbInsert("inquiries", [row]);
      if (error) {
        return {
          success: false,
          message: `Wholesale inquiry failed to record: ${error.message}.`,
        };
      }
    } else {
      const supabase = await createClient();
      const { error } = await supabase.from("inquiries").insert(row);
      if (error) {
        return {
          success: false,
          message: `Wholesale inquiry failed to record: ${error.message}.`,
        };
      }
    }

    return {
      success: true,
      message: "Your wholesale atelier dossier has been received. Our export director will contact you with current parcel price sheets and video scans.",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      message: `Wholesale inquiry transmission failed: ${msg}.`,
    };
  }
}
