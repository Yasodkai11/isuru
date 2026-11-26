import "server-only";
import pg from "pg";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type SiteTable =
  | "gemstones"
  | "profiles"
  | "staff_members"
  | "orders"
  | "order_items"
  | "inquiries"
  | "seo_records"
  | "categories"
  | "media_assets"
  | "store_settings";

const ALLOWED: ReadonlySet<string> = new Set([
  "gemstones",
  "profiles",
  "staff_members",
  "orders",
  "order_items",
  "inquiries",
  "seo_records",
  "categories",
  "media_assets",
  "store_settings",
]);

export type DbError = { message: string; code?: string };
export type DbResult<T> = { data: T | null; error: DbError | null; count?: number | null };

let pool: pg.Pool | null = null;

export function isMotherCanary(): boolean {
  return Boolean(process.env.ISURU_DATABASE_URL?.trim());
}

export function motherCanaryLabel(): string {
  return isMotherCanary() ? "mother:isuru (role_isuru)" : "supabase:public";
}

function assertTable(table: string): asserts table is SiteTable {
  if (!ALLOWED.has(table)) throw new Error(`Table not allowed: ${table}`);
}

function getPool(): pg.Pool {
  const connectionString = process.env.ISURU_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("ISURU_DATABASE_URL is not set");
  if (!pool) {
    pool = new pg.Pool({
      connectionString,
      max: 8,
      options: "-c search_path=isuru",
    });
  }
  return pool;
}

function asError(err: unknown): DbError {
  if (err && typeof err === "object" && "message" in err) {
    const e = err as { message: string; code?: string };
    return { message: e.message, code: e.code };
  }
  return { message: err instanceof Error ? err.message : "Database error" };
}

export function sanitizeDbError(err: unknown): string {
  return asError(err)
    .message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted]")
    .replace(/(?:password|pwd)\s*=\s*[^\s&]+/gi, "password=[redacted]");
}

function getSupabase(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key || url.includes("mock-isuru")) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bindJson(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
}

export async function dbInsert<T extends Record<string, unknown>>(
  table: SiteTable,
  rows: T[],
): Promise<DbResult<T[]>> {
  assertTable(table);
  if (isMotherCanary()) {
    try {
      if (!rows.length) return { data: [], error: null };
      const keys = Object.keys(rows[0]);
      const cols = keys.map((k) => `"${k}"`).join(", ");
      const values: unknown[] = [];
      const valueSql = rows
        .map((row, ri) => {
          const placeholders = keys.map((k, ki) => {
            const v = row[k];
            values.push(bindJson(v));
            if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
              return `$${ri * keys.length + ki + 1}::text[]`;
            }
            if (v !== null && typeof v === "object") {
              return `$${ri * keys.length + ki + 1}::jsonb`;
            }
            return `$${ri * keys.length + ki + 1}`;
          });
          return `(${placeholders.join(", ")})`;
        })
        .join(", ");
      const res = await getPool().query(
        `INSERT INTO ${table} (${cols}) VALUES ${valueSql} RETURNING *`,
        values,
      );
      return { data: res.rows as T[], error: null };
    } catch (err) {
      return { data: null, error: asError(err) };
    }
  }
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: { message: "Database not connected" } };
  const { data, error } = await supabase
    .from(table)
    .insert(rows as never)
    .select();
  return {
    data: (data as T[] | null) ?? null,
    error: error ? { message: error.message, code: error.code } : null,
  };
}

export async function dbSelect<T = Record<string, unknown>>(
  table: SiteTable,
  opts: {
    columns?: string;
    order?: { column: string; ascending?: boolean };
    limit?: number;
    eq?: { column: string; value: unknown };
    head?: boolean;
  } = {},
): Promise<DbResult<T[]>> {
  assertTable(table);
  if (isMotherCanary()) {
    try {
      const cols =
        opts.columns && opts.columns !== "*"
          ? opts.columns
              .split(",")
              .map((c) => `"${c.trim()}"`)
              .join(", ")
          : "*";
      const values: unknown[] = [];
      let sql = `SELECT ${opts.head ? "1" : cols} FROM ${table}`;
      const where: string[] = [];
      if (opts.eq) {
        values.push(opts.eq.value);
        where.push(`"${opts.eq.column}" = $${values.length}`);
      }
      if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
      if (opts.order) {
        sql += ` ORDER BY "${opts.order.column}" ${
          opts.order.ascending === false ? "DESC" : "ASC"
        }`;
      }
      if (opts.head) {
        const countSql = `SELECT COUNT(*)::int AS c FROM ${table}${
          where.length ? ` WHERE ${where.join(" AND ")}` : ""
        }`;
        const countRes = await getPool().query(countSql, values);
        return { data: [], error: null, count: Number(countRes.rows[0]?.c ?? 0) };
      }
      if (opts.limit != null) sql += ` LIMIT ${Number(opts.limit)}`;
      const res = await getPool().query(sql, values);
      return { data: res.rows as T[], error: null, count: res.rowCount };
    } catch (err) {
      return { data: null, error: asError(err) };
    }
  }
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: { message: "Database not connected" } };
  let q = supabase
    .from(table)
    .select(opts.columns ?? "*", opts.head ? { count: "exact", head: true } : undefined);
  if (opts.eq) q = q.eq(opts.eq.column, opts.eq.value as string);
  if (opts.order) q = q.order(opts.order.column, { ascending: opts.order.ascending !== false });
  if (opts.limit != null) q = q.limit(opts.limit);
  const { data, error, count } = await q;
  return {
    data: (data as T[] | null) ?? null,
    error: error ? { message: error.message, code: error.code } : null,
    count: count ?? null,
  };
}

export async function countTable(table: SiteTable): Promise<DbResult<null>> {
  const result = await dbSelect(table, { head: true });
  return { data: null, error: result.error, count: result.count };
}

export async function dbUpdate<T extends Record<string, unknown>>(
  table: SiteTable,
  patch: T,
  eq: { column: string; value: unknown },
): Promise<DbResult<T[]>> {
  assertTable(table);
  if (isMotherCanary()) {
    try {
      const keys = Object.keys(patch);
      if (!keys.length) return { data: [], error: null };
      const values: unknown[] = [];
      const sets = keys.map((k) => {
        const v = patch[k];
        values.push(bindJson(v));
        if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
          return `"${k}" = $${values.length}::text[]`;
        }
        if (v !== null && typeof v === "object") {
          return `"${k}" = $${values.length}::jsonb`;
        }
        return `"${k}" = $${values.length}`;
      });
      values.push(eq.value);
      const res = await getPool().query(
        `UPDATE ${table} SET ${sets.join(", ")} WHERE "${eq.column}" = $${values.length} RETURNING *`,
        values,
      );
      return { data: res.rows as T[], error: null, count: res.rowCount };
    } catch (err) {
      return { data: null, error: asError(err) };
    }
  }
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: { message: "Database not connected" } };
  const { data, error } = await supabase
    .from(table)
    .update(patch as never)
    .eq(eq.column, eq.value as string)
    .select();
  return {
    data: (data as T[] | null) ?? null,
    error: error ? { message: error.message, code: error.code } : null,
  };
}

export async function dbDelete(
  table: SiteTable,
  eq: { column: string; value: unknown },
): Promise<DbResult<null>> {
  assertTable(table);
  if (isMotherCanary()) {
    try {
      const res = await getPool().query(
        `DELETE FROM ${table} WHERE "${eq.column}" = $1`,
        [eq.value],
      );
      return { data: null, error: null, count: res.rowCount };
    } catch (err) {
      return { data: null, error: asError(err) };
    }
  }
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: { message: "Database not connected" } };
  const { error, count } = await supabase
    .from(table)
    .delete({ count: "exact" })
    .eq(eq.column, eq.value as string);
  return {
    data: null,
    error: error ? { message: error.message, code: error.code } : null,
    count: count ?? null,
  };
}

export function isDbConfigured(): boolean {
  if (isMotherCanary()) return true;
  return Boolean(getSupabase());
}

export async function dbUpsert<T extends Record<string, unknown>>(
  table: SiteTable,
  row: T,
  conflictColumn: string,
): Promise<DbResult<T[]>> {
  assertTable(table);
  if (isMotherCanary()) {
    try {
      const keys = Object.keys(row);
      if (!keys.length) return { data: [], error: null };
      const cols = keys.map((k) => `"${k}"`).join(", ");
      const values: unknown[] = [];
      const placeholders = keys.map((k) => {
        const v = row[k];
        values.push(bindJson(v));
        if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
          return `$${values.length}::text[]`;
        }
        if (v !== null && typeof v === "object") {
          return `$${values.length}::jsonb`;
        }
        return `$${values.length}`;
      });
      const updates = keys
        .filter((k) => k !== conflictColumn)
        .map((k) => `"${k}" = EXCLUDED."${k}"`)
        .join(", ");
      const res = await getPool().query(
        `INSERT INTO ${table} (${cols}) VALUES (${placeholders.join(", ")})
         ON CONFLICT ("${conflictColumn}") DO UPDATE SET ${updates}
         RETURNING *`,
        values,
      );
      return { data: res.rows as T[], error: null, count: res.rowCount };
    } catch (err) {
      return { data: null, error: asError(err) };
    }
  }
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: { message: "Database not connected" } };
  const { data, error } = await supabase
    .from(table)
    .upsert(row as never, { onConflict: conflictColumn })
    .select();
  return {
    data: (data as T[] | null) ?? null,
    error: error ? { message: error.message, code: error.code } : null,
  };
}

/** Run work in a single mother Postgres transaction (role_isuru / search_path=isuru). */
export async function withMotherTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  if (!isMotherCanary()) {
    throw new Error("withMotherTransaction requires ISURU_DATABASE_URL");
  }
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  } finally {
    client.release();
  }
}
