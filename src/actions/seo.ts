"use server";

import { cache } from "react";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { AdminSEORecord } from "@/types/admin";
import { INITIAL_ADMIN_SEO } from "@/lib/admin-seed";
import { requireAdminSession } from "@/lib/auth-checks";
import { Database } from "@/types/supabase";

/**
 * Fast cached lookup for Next.js SSR generateMetadata.
 * Queries Supabase seo_records table if configured, otherwise falls back to seed defaults.
 */
function mapSeoRow(data: {
  id: string;
  page_path: string;
  page_title: string;
  meta_title: string;
  meta_description: string;
  keywords?: string[] | null;
  og_title?: string | null;
  og_description?: string | null;
  og_image?: string | null;
  canonical_url: string;
  schema_type?: string | null;
  index_status?: string | null;
  last_audited?: string | null;
}): AdminSEORecord {
  return {
    id: data.id,
    pagePath: data.page_path,
    pageTitle: data.page_title,
    metaTitle: data.meta_title,
    metaDescription: data.meta_description,
    keywords: data.keywords || [],
    ogTitle: data.og_title || undefined,
    ogDescription: data.og_description || undefined,
    ogImage: data.og_image || undefined,
    canonicalUrl: data.canonical_url,
    schemaType: (data.schema_type as AdminSEORecord["schemaType"]) || "Organization",
    indexStatus: (data.index_status as AdminSEORecord["indexStatus"]) || "indexed",
    lastAudited: data.last_audited || new Date().toISOString(),
  };
}

export const getSEORecordByPath = cache(async (path: string): Promise<AdminSEORecord | null> => {
  try {
    const { isMotherCanary, dbSelect } = await import("@/lib/site-db");
    if (isMotherCanary()) {
      const { data, error } = await dbSelect("seo_records", {
        eq: { column: "page_path", value: path },
        limit: 1,
      });
      if (!error && data?.[0]) {
        return mapSeoRow(data[0] as Parameters<typeof mapSeoRow>[0]);
      }
    }
  } catch (err) {
    console.warn(`[getSEORecordByPath] Mother lookup failed for ${path}:`, err);
  }

  if (isSupabaseConfigured) {
    try {
      const supabase = await createClient();
      const projectedSeoColumns =
        "id, page_path, page_title, meta_title, meta_description, keywords, og_title, og_description, og_image, canonical_url, schema_type, index_status, last_audited";
      const { data, error } = await supabase
        .from("seo_records")
        .select(projectedSeoColumns)
        .eq("page_path", path)
        .maybeSingle();

      if (!error && data) {
        return mapSeoRow(data);
      }
    } catch (err) {
      console.warn(`[getSEORecordByPath] Falling back to seed for ${path}:`, err);
    }
  }

  return INITIAL_ADMIN_SEO.find((r) => r.pagePath === path) || null;
});

/**
 * Retrieves all SEO records for the admin portal.
 */
export async function getAllSEORecordsAction(): Promise<{
  success: boolean;
  records: AdminSEORecord[];
  error?: string;
}> {
  try {
    const { isMotherCanary, dbSelect } = await import("@/lib/site-db");
    if (isMotherCanary()) {
      const { data, error } = await dbSelect("seo_records", {
        order: { column: "page_path", ascending: true },
        limit: 500,
      });
      if (!error && data && data.length > 0) {
        return {
          success: true,
          records: data.map((d) =>
            mapSeoRow(d as Parameters<typeof mapSeoRow>[0]),
          ),
        };
      }
    }
  } catch (err) {
    console.warn("[getAllSEORecordsAction] Mother fetch error:", err);
  }

  if (isSupabaseConfigured) {
    try {
      const supabase = await createClient();
      const projectedSeoColumns =
        "id, page_path, page_title, meta_title, meta_description, keywords, og_title, og_description, og_image, canonical_url, schema_type, index_status, last_audited";
      const { data, error } = await supabase
        .from("seo_records")
        .select(projectedSeoColumns)
        .order("page_path", { ascending: true });

      if (!error && data && data.length > 0) {
        const records: AdminSEORecord[] = data.map((d) => ({
          id: d.id,
          pagePath: d.page_path,
          pageTitle: d.page_title,
          metaTitle: d.meta_title,
          metaDescription: d.meta_description,
          keywords: d.keywords || [],
          ogTitle: d.og_title || undefined,
          ogDescription: d.og_description || undefined,
          ogImage: d.og_image || undefined,
          canonicalUrl: d.canonical_url,
          schemaType: (d.schema_type as AdminSEORecord["schemaType"]) || "Organization",
          indexStatus: (d.index_status as AdminSEORecord["indexStatus"]) || "indexed",
          lastAudited: d.last_audited || new Date().toISOString(),
        }));
        return { success: true, records };
      }
    } catch (err) {
      console.warn("[getAllSEORecordsAction] Database fetch error, falling back to seed:", err);
    }
  }

  return { success: true, records: INITIAL_ADMIN_SEO };
}

/**
 * Persists changes made in the Admin SEO console to Supabase and invalidates SSR cache.
 */
export async function updateSEORecordAction(
  id: string,
  pagePath: string,
  updates: Partial<AdminSEORecord>
): Promise<{ success: boolean; message: string; error?: string }> {
  try {
    // 1. Authorize admin session
    await requireAdminSession();

    // 2. Persist to mother or legacy Supabase
    const existing = INITIAL_ADMIN_SEO.find((r) => r.id === id || r.pagePath === pagePath);
    const insertPayload: Database["public"]["Tables"]["seo_records"]["Insert"] = {
      id,
      page_path: pagePath,
      page_title: updates.pageTitle ?? existing?.pageTitle ?? pagePath,
      meta_title: updates.metaTitle ?? existing?.metaTitle ?? pagePath,
      meta_description: updates.metaDescription ?? existing?.metaDescription ?? "",
      canonical_url: updates.canonicalUrl ?? existing?.canonicalUrl ?? `https://isurugems.com${pagePath}`,
      keywords: updates.keywords ?? existing?.keywords ?? [],
      og_title: updates.ogTitle !== undefined ? updates.ogTitle : (existing?.ogTitle || null),
      og_description: updates.ogDescription !== undefined ? updates.ogDescription : (existing?.ogDescription || null),
      og_image: updates.ogImage !== undefined ? updates.ogImage : (existing?.ogImage || null),
      schema_type: updates.schemaType ?? existing?.schemaType ?? "CollectionPage",
      index_status: updates.indexStatus ?? existing?.indexStatus ?? "indexed",
      last_audited: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { isMotherCanary, dbUpsert } = await import("@/lib/site-db");
    if (isMotherCanary()) {
      const { error } = await dbUpsert(
        "seo_records",
        insertPayload as Record<string, unknown>,
        "id",
      );
      if (error) throw new Error(error.message);
    } else if (isSupabaseConfigured) {
      const supabase = await createAdminClient();
      const { error } = await supabase
        .from("seo_records")
        .upsert(insertPayload, { onConflict: "id" });
      if (error) throw new Error(error.message);
    }

    // 3. Revalidate Next.js SSR/ISR cache for target route and admin portal
    revalidatePath(pagePath);
    revalidatePath("/admin/seo");

    return {
      success: true,
      message: `SEO metadata successfully updated and SSR cache revalidated for ${pagePath}.`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      message: "Failed to persist SEO updates to live server.",
      error: msg,
    };
  }
}
