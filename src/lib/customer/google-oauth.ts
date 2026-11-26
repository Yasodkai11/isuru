import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

const STATE_COOKIE = "isuru_google_oauth";
const STATE_TTL_MS = 10 * 60 * 1000;

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

function oauthSecret(): string {
  const s =
    process.env.ISURU_CUSTOMER_SESSION_SECRET?.trim() ||
    process.env.ISURU_ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    process.env.GOOGLE_CLIENT_SECRET?.trim() ||
    "";
  if (s.length < 24) {
    throw new Error("OAuth state secret missing");
  }
  return s;
}

function signState(payload: string): string {
  return createHmac("sha256", oauthSecret()).update(payload).digest("base64url");
}

export function getGoogleRedirectUri(): string {
  const origin = (
    process.env.NEXT_PUBLIC_SITE_URL?.trim() || "http://localhost:3000"
  ).replace(/\/$/, "");
  return `${origin}/auth/callback`;
}

export function buildGoogleAuthorizationUrl(state: string): string {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not set");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    access_type: "online",
    prompt: "select_account",
    include_granted_scopes: "true",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export type GoogleOAuthIntent = "collector" | "admin";

export async function beginGoogleOAuth(
  nextPath: string,
  intent: GoogleOAuthIntent = "collector",
): Promise<string> {
  const nonce = randomBytes(24).toString("base64url");
  const exp = Date.now() + STATE_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ n: nonce, next: nextPath, exp, intent }),
    "utf8",
  ).toString("base64url");
  const sig = signState(payload);
  const jar = await cookies();
  jar.set(STATE_COOKIE, `${payload}.${sig}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(STATE_TTL_MS / 1000),
  });
  return nonce;
}

export async function consumeGoogleOAuthState(
  state: string | null,
): Promise<{ next: string; intent: GoogleOAuthIntent } | null> {
  if (!state?.trim()) return null;
  const jar = await cookies();
  const raw = jar.get(STATE_COOKIE)?.value;
  jar.set(STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = signState(payload);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  let parsed: { n?: string; next?: string; exp?: number; intent?: string };
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      n?: string;
      next?: string;
      exp?: number;
      intent?: string;
    };
  } catch {
    return null;
  }
  if (!parsed.n || parsed.n !== state) return null;
  if (!parsed.exp || parsed.exp < Date.now()) return null;
  const intent: GoogleOAuthIntent =
    parsed.intent === "admin" ? "admin" : "collector";
  const fallback = intent === "admin" ? "/admin" : "/account";
  return {
    next: typeof parsed.next === "string" ? parsed.next : fallback,
    intent,
  };
}

export type GoogleProfile = {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string | null;
};

export async function exchangeGoogleCode(code: string): Promise<GoogleProfile> {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth is not configured");
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getGoogleRedirectUri(),
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Google token exchange failed (${tokenRes.status})`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error("Google token response missing access_token");
  }

  const userRes = await fetch(
    "https://openidconnect.googleapis.com/v1/userinfo",
    { headers: { Authorization: `Bearer ${tokenJson.access_token}` } },
  );
  if (!userRes.ok) {
    throw new Error(`Google userinfo failed (${userRes.status})`);
  }
  const profile = (await userRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!profile.sub || !profile.email) {
    throw new Error("Google profile missing sub/email");
  }
  return {
    sub: profile.sub,
    email: profile.email.trim().toLowerCase(),
    email_verified: Boolean(profile.email_verified),
    name: profile.name?.trim() || null,
  };
}
