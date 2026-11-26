import { NextResponse } from "next/server";

import { verifyIsAdmin } from "@/actions/auth";
import {
  consumeGoogleOAuthState,
  exchangeGoogleCode,
  isGoogleOAuthConfigured,
} from "@/lib/customer/google-oauth";
import {
  isCustomerAuthConfigured,
  setCustomerSession,
} from "@/lib/customer/session";
import { upsertCustomerFromGoogle } from "@/lib/customer/users";
import {
  isAdminAuthConfigured,
  setAdminSession,
} from "@/lib/admin/session";
import { authenticateAdminFromGoogle } from "@/lib/admin/users";
import { isMotherCanary } from "@/lib/site-db";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/server";

const ALLOWED_PROD_HOSTS = new Set(["isuruceylon.com", "www.isuruceylon.com"]);

function getSafeRedirectBase(request: Request, origin: string): string {
  const isLocalEnv = process.env.NODE_ENV === "development";
  if (isLocalEnv) {
    return origin;
  }

  const forwardedHost = request.headers.get("x-forwarded-host")?.toLowerCase()?.trim();
  if (forwardedHost && ALLOWED_PROD_HOSTS.has(forwardedHost)) {
    return `https://${forwardedHost}`;
  }

  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (
    configuredSiteUrl &&
    (configuredSiteUrl.startsWith("https://") ||
      configuredSiteUrl.startsWith("http://"))
  ) {
    return configuredSiteUrl.replace(/\/+$/, "");
  }

  return "https://isuruceylon.com";
}

function safeNext(next: string | null | undefined, fallback: string): string {
  if (
    !next ||
    !next.startsWith("/") ||
    next.startsWith("//") ||
    next.includes("\\")
  ) {
    return fallback;
  }
  return next;
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const next = searchParams.get("next");
  const redirectBase = getSafeRedirectBase(request, origin);

  const motherGoogle =
    isMotherCanary() &&
    isGoogleOAuthConfigured() &&
    (isCustomerAuthConfigured() || isAdminAuthConfigured());

  if (motherGoogle && code) {
    try {
      const verified = await consumeGoogleOAuthState(state);
      if (!verified) {
        return NextResponse.redirect(
          `${redirectBase}/login?error=oauth_exchange_failed`,
        );
      }

      const profile = await exchangeGoogleCode(code);
      if (!profile.email_verified) {
        const failPath =
          verified.intent === "admin"
            ? `/admin/login?error=oauth_exchange_failed`
            : `/login?error=oauth_exchange_failed`;
        return NextResponse.redirect(`${redirectBase}${failPath}`);
      }

      if (verified.intent === "admin") {
        if (!isAdminAuthConfigured()) {
          return NextResponse.redirect(
            `${redirectBase}/admin/login?error=oauth_exchange_failed`,
          );
        }
        const admin = await authenticateAdminFromGoogle({
          sub: profile.sub,
          email: profile.email,
          name: profile.name,
        });
        if (!admin) {
          return NextResponse.redirect(
            `${redirectBase}/admin/login?error=admin_unauthorized&role=admin&email=${encodeURIComponent(profile.email)}`,
          );
        }
        await setAdminSession(admin.email, admin.role, admin.full_name);
        const target = safeNext(verified.next, "/admin");
        const adminTarget = target.startsWith("/admin") ? target : "/admin";
        return NextResponse.redirect(`${redirectBase}${adminTarget}`);
      }

      if (!isCustomerAuthConfigured()) {
        return NextResponse.redirect(
          `${redirectBase}/login?error=oauth_exchange_failed`,
        );
      }
      const user = await upsertCustomerFromGoogle({
        sub: profile.sub,
        email: profile.email,
        name: profile.name,
      });
      await setCustomerSession(user.id, user.email, user.full_name);
      const target = safeNext(verified.next, "/account");
      return NextResponse.redirect(`${redirectBase}${target}`);
    } catch {
      return NextResponse.redirect(
        `${redirectBase}/login?error=oauth_exchange_failed`,
      );
    }
  }

  // Legacy soak only: Supabase Auth Google when mother staff/collector Google is off
  if (code && isSupabaseConfigured) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && data.user) {
      const isAdmin = await verifyIsAdmin(data.user.email, data.user.id);

      let target = safeNext(next, isAdmin ? "/admin" : "/account");

      if (target.startsWith("/admin") && !isAdmin) {
        return NextResponse.redirect(
          `${redirectBase}/login?error=admin_unauthorized&role=admin&email=${encodeURIComponent(data.user.email || "")}`,
        );
      }

      if (isAdmin && !next) {
        target = "/admin";
      }

      return NextResponse.redirect(`${redirectBase}${target}`);
    }
  }

  return NextResponse.redirect(
    `${redirectBase}/login?error=oauth_exchange_failed`,
  );
}
