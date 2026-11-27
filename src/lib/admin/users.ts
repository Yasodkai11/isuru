import "server-only";
import pg from "pg";
import { hashPassword, verifyPassword } from "@/lib/admin/password";

let pool: pg.Pool | null = null;

function getPool(): pg.Pool {
  const connectionString = process.env.ISURU_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("ISURU_DATABASE_URL is not set");
  if (!pool) {
    pool = new pg.Pool({
      connectionString,
      max: 3,
      options: "-c search_path=isuru",
    });
  }
  return pool;
}

export type AdminUserRow = {
  id: string;
  email: string;
  role: string;
  full_name: string | null;
};

export async function authenticateAdmin(
  email: string,
  password: string,
): Promise<AdminUserRow | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !password) return null;
  const res = await getPool().query(
    `SELECT id::text AS id, email, role, full_name, password_hash
     FROM admin_users
     WHERE lower(email) = $1 AND disabled_at IS NULL
     LIMIT 1`,
    [normalized],
  );
  const row = res.rows[0] as
    | {
        id: string;
        email: string;
        role: string;
        full_name: string | null;
        password_hash: string | null;
      }
    | undefined;
  if (!row?.password_hash) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  await getPool().query(
    `UPDATE admin_users
     SET last_login_at = timezone('utc', now()), updated_at = timezone('utc', now())
     WHERE id = $1::uuid`,
    [row.id],
  );
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    full_name: row.full_name,
  };
}

/**
 * Staff Google on mother. Never creates admin_users - Google email must already
 * be an active row (or already linked via google_sub).
 */
export async function authenticateAdminFromGoogle(input: {
  sub: string;
  email: string;
  name: string | null;
}): Promise<AdminUserRow | null> {
  const email = input.email.trim().toLowerCase();
  const name = input.name?.trim() || null;
  if (!input.sub || !email) return null;

  const bySub = await getPool().query(
    `SELECT id::text AS id, email, role, full_name
     FROM admin_users
     WHERE google_sub = $1 AND disabled_at IS NULL
     LIMIT 1`,
    [input.sub],
  );
  if (bySub.rows[0]) {
    const row = bySub.rows[0] as AdminUserRow;
    await getPool().query(
      `UPDATE admin_users
       SET last_login_at = timezone('utc', now()),
           updated_at = timezone('utc', now()),
           full_name = COALESCE(NULLIF(full_name, ''), $2),
           auth_provider = CASE
             WHEN password_hash IS NOT NULL THEN 'password+google'
             ELSE 'google'
           END
       WHERE id = $1::uuid`,
      [row.id, name],
    );
    return {
      ...row,
      full_name: name || row.full_name,
    };
  }

  const byEmail = await getPool().query(
    `SELECT id::text AS id, email, role, full_name
     FROM admin_users
     WHERE lower(email) = $1 AND disabled_at IS NULL
     LIMIT 1`,
    [email],
  );
  if (!byEmail.rows[0]) return null;

  const row = byEmail.rows[0] as AdminUserRow;
  await getPool().query(
    `UPDATE admin_users
     SET google_sub = $2,
         last_login_at = timezone('utc', now()),
         updated_at = timezone('utc', now()),
         full_name = COALESCE(NULLIF(full_name, ''), $3),
         auth_provider = CASE
           WHEN password_hash IS NOT NULL THEN 'password+google'
           ELSE 'google'
         END
     WHERE id = $1::uuid`,
    [row.id, input.sub, name],
  );
  return {
    ...row,
    full_name: name || row.full_name,
  };
}

export async function upsertAdminUser(
  email: string,
  password: string,
  role = "super_admin",
  fullName = "Isuru Admin",
): Promise<AdminUserRow> {
  const normalized = email.trim().toLowerCase();
  const password_hash = hashPassword(password);
  const res = await getPool().query(
    `INSERT INTO admin_users (email, password_hash, role, full_name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           role = EXCLUDED.role,
           full_name = EXCLUDED.full_name,
           updated_at = timezone('utc', now()),
           disabled_at = NULL
     RETURNING id::text AS id, email, role, full_name`,
    [normalized, password_hash, role, fullName],
  );
  return res.rows[0] as AdminUserRow;
}
