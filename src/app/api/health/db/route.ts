import { NextResponse } from "next/server";
import {
  countTable,
  isDbConfigured,
  isMotherCanary,
  motherCanaryLabel,
  sanitizeDbError,
} from "@/lib/site-db";

export const runtime = "nodejs";

export async function GET() {
  if (!isDbConfigured()) {
    return NextResponse.json({
      ok: false,
      mode: motherCanaryLabel(),
      motherCanary: isMotherCanary(),
      configured: false,
    });
  }

  try {
    const gemstones = await countTable("gemstones");
    const categories = await countTable("categories");
    const inquiries = await countTable("inquiries");
    if (gemstones.error || categories.error || inquiries.error) {
      return NextResponse.json(
        {
          ok: false,
          mode: motherCanaryLabel(),
          motherCanary: isMotherCanary(),
          error: sanitizeDbError(gemstones.error || categories.error || inquiries.error),
        },
        { status: 500 },
      );
    }
    return NextResponse.json({
      ok: true,
      mode: motherCanaryLabel(),
      motherCanary: isMotherCanary(),
      counts: {
        gemstones: gemstones.count ?? 0,
        categories: categories.count ?? 0,
        inquiries: inquiries.count ?? 0,
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        mode: motherCanaryLabel(),
        motherCanary: isMotherCanary(),
        error: sanitizeDbError(err),
      },
      { status: 500 },
    );
  }
}
