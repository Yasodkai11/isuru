import "server-only";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { hashPassword, verifyPassword } from "@/lib/admin/password";

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

function hashResetToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

let pool: pg.Pool | null = null;

function getPool(): pg.Pool {
  const connectionString = process.env.ISURU_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("ISURU_DATABASE_URL is not set");
  if (!pool) {
    pool = new pg.Pool({
      connectionString,
      max: 5,
      options: "-c search_path=isuru",
    });
  }
  return pool;
}

export type CustomerUserRow = {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
};

async function ensureProfile(
  client: pg.PoolClient,
  user: CustomerUserRow,
): Promise<void> {
  await client.query(
    `INSERT INTO profiles (id, user_id, full_name, email, phone)
     VALUES ($1::uuid, $1::uuid, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE
       SET user_id = COALESCE(profiles.user_id, EXCLUDED.user_id),
           full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), profiles.full_name),
           phone = COALESCE(EXCLUDED.phone, profiles.phone),
           updated_at = timezone('utc', now())`,
    [user.id, user.full_name || "Collector", user.email, user.phone],
  );
}

export async function authenticateCustomer(
  email: string,
  password: string,
): Promise<CustomerUserRow | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !password) return null;
  const res = await getPool().query(
    `SELECT id::text AS id, email, full_name, phone, password_hash
     FROM customer_users
     WHERE lower(email) = $1 AND disabled_at IS NULL
     LIMIT 1`,
    [normalized],
  );
  const row = res.rows[0] as
    | {
        id: string;
        email: string;
        full_name: string | null;
        phone: string | null;
        password_hash: string | null;
      }
    | undefined;
  if (!row?.password_hash) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  await getPool().query(
    `UPDATE customer_users
     SET last_login_at = timezone('utc', now()), updated_at = timezone('utc', now())
     WHERE id = $1::uuid`,
    [row.id],
  );
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    phone: row.phone,
  };
}

export async function registerCustomer(
  email: string,
  password: string,
  fullName: string,
): Promise<
  { ok: true; user: CustomerUserRow } | { ok: false; error: string }
> {
  const normalized = email.trim().toLowerCase();
  const name = fullName.trim();
  if (!normalized || !password || !name) {
    return { ok: false, error: "Invalid registration details." };
  }

  const password_hash = hashPassword(password);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT id FROM customer_users WHERE lower(email) = $1 LIMIT 1`,
      [normalized],
    );
    if (existing.rows[0]) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        error: "Could not create your account. Please try again.",
      };
    }

    const inserted = await client.query<{
      id: string;
      email: string;
      full_name: string | null;
      phone: string | null;
    }>(
      `INSERT INTO customer_users (email, password_hash, full_name, auth_provider)
       VALUES ($1, $2, $3, 'password')
       RETURNING id::text AS id, email, full_name, phone`,
      [normalized, password_hash, name],
    );
    const user = inserted.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      return { ok: false, error: "Could not create your account. Please try again." };
    }

    await ensureProfile(client, user);
    await client.query("COMMIT");
    return { ok: true, user };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    const message = err instanceof Error ? err.message : "unknown";
    if (message.includes("unique") || message.includes("isuru_customer_users_email_key")) {
      return {
        ok: false,
        error: "Could not create your account. Please try again.",
      };
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function upsertCustomerFromGoogle(input: {
  sub: string;
  email: string;
  name: string | null;
}): Promise<CustomerUserRow> {
  const email = input.email.trim().toLowerCase();
  const name = input.name?.trim() || null;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    const bySub = await client.query<CustomerUserRow>(
      `SELECT id::text AS id, email, full_name, phone
       FROM customer_users
       WHERE google_sub = $1 AND disabled_at IS NULL
       LIMIT 1`,
      [input.sub],
    );
    if (bySub.rows[0]) {
      const user = bySub.rows[0];
      await client.query(
        `UPDATE customer_users
         SET last_login_at = timezone('utc', now()),
             updated_at = timezone('utc', now()),
             full_name = COALESCE(NULLIF(full_name, ''), $2),
             auth_provider = CASE
               WHEN password_hash IS NOT NULL THEN 'password+google'
               ELSE 'google'
             END
         WHERE id = $1::uuid`,
        [user.id, name],
      );
      await ensureProfile(client, {
        ...user,
        full_name: name || user.full_name,
      });
      await client.query("COMMIT");
      return { ...user, full_name: name || user.full_name };
    }

    const byEmail = await client.query<CustomerUserRow>(
      `SELECT id::text AS id, email, full_name, phone
       FROM customer_users
       WHERE lower(email) = $1 AND disabled_at IS NULL
       LIMIT 1`,
      [email],
    );
    if (byEmail.rows[0]) {
      const user = byEmail.rows[0];
      await client.query(
        `UPDATE customer_users
         SET google_sub = $2,
             last_login_at = timezone('utc', now()),
             updated_at = timezone('utc', now()),
             full_name = COALESCE(NULLIF(full_name, ''), $3),
             auth_provider = CASE
               WHEN password_hash IS NOT NULL THEN 'password+google'
               ELSE 'google'
             END
         WHERE id = $1::uuid`,
        [user.id, input.sub, name],
      );
      await ensureProfile(client, {
        ...user,
        full_name: name || user.full_name,
      });
      await client.query("COMMIT");
      return { ...user, full_name: name || user.full_name };
    }

    const inserted = await client.query<CustomerUserRow>(
      `INSERT INTO customer_users (email, password_hash, full_name, google_sub, auth_provider, last_login_at)
       VALUES ($1, NULL, $2, $3, 'google', timezone('utc', now()))
       RETURNING id::text AS id, email, full_name, phone`,
      [email, name, input.sub],
    );
    const user = inserted.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      throw new Error("Could not create Google collector");
    }
    await ensureProfile(client, user);
    await client.query("COMMIT");
    return user;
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

export async function issuePasswordResetToken(
  email: string,
): Promise<{ token: string; email: string; full_name: string | null } | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashResetToken(token);
  const expires = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
  const res = await getPool().query<{
    email: string;
    full_name: string | null;
  }>(
    `UPDATE customer_users
     SET reset_token_hash = $2,
         reset_token_expires_at = $3::timestamptz,
         updated_at = timezone('utc', now())
     WHERE lower(email) = $1 AND disabled_at IS NULL
     RETURNING email, full_name`,
    [normalized, tokenHash, expires],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { token, email: row.email, full_name: row.full_name };
}
