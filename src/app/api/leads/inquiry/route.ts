import { NextResponse } from "next/server";
import {
  dbInsert,
  isMotherCanary,
  motherCanaryLabel,
  sanitizeDbError,
} from "@/lib/site-db";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const fullName = body.full_name ?? body.fullName;
    const email = body.email;
    const country = body.country;
    const message = body.message;
    if (!fullName || !email || !country || !message) {
      return NextResponse.json(
        { error: "full_name, email, country, and message are required." },
        { status: 400 },
      );
    }

    const { data, error } = await dbInsert("inquiries", [
      {
        full_name: String(fullName).trim(),
        email: String(email).trim().toLowerCase(),
        phone: body.phone ? String(body.phone).trim() : null,
        country: String(country).trim(),
        message: String(message).trim(),
        gem_id: body.gem_id ?? body.gemId ?? null,
        gem_name: body.gem_name ?? body.gemName ?? null,
        preferred_currency: body.preferred_currency ?? body.preferredCurrency ?? "USD",
        status: "pending",
      },
    ]);

    if (error) {
      return NextResponse.json({ error: sanitizeDbError(error) }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      inquiry: data?.[0] ?? null,
      mode: motherCanaryLabel(),
      motherCanary: isMotherCanary(),
    });
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
