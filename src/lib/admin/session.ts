import "server-only";
import { cookies } from "next/headers";
import {
  decodeSessionToken,
  encodeSessionToken,
  type IsuruAdminSession,
} from "@/lib/admin/session-token";

export const ISURU_ADMIN_COOKIE = "isuru_admin_session";
const MAX_AGE_SEC = 60 * 60 * 12;

export type { IsuruAdminSession };

function secret(): string {
  const s =
    process.env.ISURU_ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    "";
  if (!s || s.length < 24) {
    throw new Error("ISURU_ADMIN_SESSION_SECRET must be set (min 24 chars)");
  }
  return s;
}

export function isAdminAuthConfigured(): boolean {
  const s =
    process.env.ISURU_ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    "";
  return s.length >= 24;
}

export function decodeSession(token: string | undefined | null): IsuruAdminSession | null {
  try {
    return decodeSessionToken(token, secret());
  } catch {
    return null;
  }
}

export async function readAdminSession(): Promise<IsuruAdminSession | null> {
  try {
    const jar = await cookies();
    return decodeSession(jar.get(ISURU_ADMIN_COOKIE)?.value);
  } catch {
    return null;
  }
}

export async function setAdminSession(
  email: string,
  role: string,
  fullName?: string | null,
): Promise<void> {
  const token = encodeSessionToken(
    {
      email: email.toLowerCase(),
      role,
      full_name: fullName || undefined,
      exp: Date.now() + MAX_AGE_SEC * 1000,
    },
    secret(),
  );
  const jar = await cookies();
  jar.set(ISURU_ADMIN_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SEC,
  });
}

export async function clearAdminSession(): Promise<void> {
  const jar = await cookies();
  jar.set(ISURU_ADMIN_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
