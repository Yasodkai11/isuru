import { NextResponse } from "next/server";
import {
  isDbConfigured,
  isMotherCanary,
  motherCanaryLabel,
} from "@/lib/site-db";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({
    status: "ok",
    mode: motherCanaryLabel(),
    motherCanary: isMotherCanary(),
    configured: isDbConfigured(),
  });
}
