import { NextResponse } from "next/server";
import {
  dbSelect,
  isMotherCanary,
  motherCanaryLabel,
  sanitizeDbError,
} from "@/lib/site-db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get("limit") || "50") || 50, 200);
    const { data, error } = await dbSelect("gemstones", {
      order: { column: "created_at", ascending: false },
      limit,
      eq: url.searchParams.get("featured") === "1"
        ? { column: "featured", value: true }
        : undefined,
    });
    if (error) {
      return NextResponse.json({ error: sanitizeDbError(error) }, { status: 500 });
    }
    return NextResponse.json({
      gemstones: data || [],
      mode: motherCanaryLabel(),
      motherCanary: isMotherCanary(),
    });
  } catch (err) {
    return NextResponse.json({ error: sanitizeDbError(err) }, { status: 500 });
  }
}
