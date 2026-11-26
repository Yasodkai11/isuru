import "server-only";
import { cookies } from "next/headers";
import {
  decodeCustomerSessionToken,
  encodeCustomerSessionToken,
  type IsuruCustomerSession,
} from "@/lib/customer/session-token";

export const ISURU_CUSTOMER_COOKIE = "isuru_customer_session";
const MAX_AGE_SEC = 60 * 60 * 24 * 30;

export type { IsuruCustomerSession };

function secret(): string {
  const s =
    process.env.ISURU_CUSTOMER_SESSION_SECRET?.trim() ||
    process.env.ISURU_ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    "";
  if (!s || s.length < 24) {
    throw new Error(
      "ISURU_CUSTOMER_SESSION_SECRET (or ISURU_ADMIN_SESSION_SECRET) must be set (min 24 chars)",
    );
  }
  return s;
}

export function isCustomerAuthConfigured(): boolean {
  const s =
    process.env.ISURU_CUSTOMER_SESSION_SECRET?.trim() ||
    process.env.ISURU_ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    "";
  return s.length >= 24;
}

export function decodeCustomerSession(
  token: string | undefined | null,
): IsuruCustomerSession | null {
  try {
    return decodeCustomerSessionToken(token, secret());
  } catch {
    return null;
  }
}

export async function readCustomerSession(): Promise<IsuruCustomerSession | null> {
  try {
    const jar = await cookies();
    return decodeCustomerSession(jar.get(ISURU_CUSTOMER_COOKIE)?.value);
  } catch {
    return null;
  }
}

export async function setCustomerSession(
  id: string,
  email: string,
  fullName?: string | null,
): Promise<void> {
  const token = encodeCustomerSessionToken(
    {
      id,
      email: email.toLowerCase(),
      full_name: fullName || undefined,
      exp: Date.now() + MAX_AGE_SEC * 1000,
    },
    secret(),
  );
  const jar = await cookies();
  jar.set(ISURU_CUSTOMER_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SEC,
  });
}

export async function clearCustomerSession(): Promise<void> {
  const jar = await cookies();
  jar.set(ISURU_CUSTOMER_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
