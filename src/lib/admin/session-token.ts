import { createHmac, timingSafeEqual } from "crypto";

export type IsuruAdminSession = {
  email: string;
  role: string;
  full_name?: string;
  exp: number;
};

function b64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromB64url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64");
}

function sign(payloadB64: string, sec: string): string {
  return b64url(createHmac("sha256", sec).update(payloadB64).digest());
}

export function encodeSessionToken(session: IsuruAdminSession, sec: string): string {
  const payloadB64 = b64url(Buffer.from(JSON.stringify(session), "utf8"));
  return `${payloadB64}.${sign(payloadB64, sec)}`;
}

export function decodeSessionToken(
  token: string | undefined | null,
  sec: string,
): IsuruAdminSession | null {
  if (!token || !token.includes(".") || !sec || sec.length < 24) return null;
  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return null;
  try {
    const expected = sign(payloadB64, sec);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(fromB64url(payloadB64).toString("utf8")) as IsuruAdminSession;
    if (!parsed?.email || !parsed?.role || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
