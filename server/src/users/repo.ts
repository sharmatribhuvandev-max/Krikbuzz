import { pool } from '../db/pool.js';

export type Role = 'fan' | 'admin';

export interface PublicUser {
  id: number;
  email: string;
  name: string;
  role: Role;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  password_hash: string;
}

const toPublic = (row: UserRow): PublicUser => ({
  id: Number(row.id),
  email: row.email,
  name: row.name,
  role: row.role,
});

export async function createUser(input: {
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
}): Promise<PublicUser | null> {
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, name, role, password_hash`,
    [input.email, input.name, input.passwordHash, input.role],
  );
  return rows[0] ? toPublic(rows[0]) : null;
}

export async function findUserByEmail(
  email: string,
): Promise<(PublicUser & { passwordHash: string }) | null> {
  const { rows } = await pool.query<UserRow>(
    'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
    [email],
  );
  return rows[0] ? { ...toPublic(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function findUserById(id: number): Promise<PublicUser | null> {
  const { rows } = await pool.query<UserRow>(
    'SELECT id, email, name, role, password_hash FROM users WHERE id = $1',
    [id],
  );
  return rows[0] ? toPublic(rows[0]) : null;
}
