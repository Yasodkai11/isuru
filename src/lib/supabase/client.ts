import { createBrowserClient } from "@supabase/ssr";
import { Database } from "@/types/supabase";

/** True when browser Supabase Auth keys are present (soak/legacy). Mother canary omits these. */
export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
);

/**
 * Creates a Supabase client for client-side components using NEXT_PUBLIC keys.
 * Never includes or exposes service-role keys.
 * No mock host fallback - wrong/missing URL must not silently open admin.
 */
export function createClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Isuru Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (Isuru project only).",
    );
  }
  if (supabaseUrl.includes("mock-isuru")) {
    throw new Error("Refusing mock Isuru Supabase URL.");
  }

  return createBrowserClient<Database>(supabaseUrl, supabaseAnonKey);
}
