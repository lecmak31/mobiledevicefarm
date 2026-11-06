import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../config/env.js';
import * as schema from './schema.js';

/**
 * NOTICEs from `CREATE ... IF NOT EXISTS` (42P06 schema, 42P07 relation) are
 * normal migration work, but the driver prints them as a full error object — in
 * deployment logs they look like a failure. We let the rest of the notices through.
 */
const IGNORED_NOTICE_CODES = new Set(['42P06', '42P07']);

const sql = postgres(env.DATABASE_URL, {
  max: 20,
  idle_timeout: 20,
  connect_timeout: 10,
  onnotice: (notice) => {
    if (!IGNORED_NOTICE_CODES.has(notice.code ?? '')) {
      console.warn(`[postgres] ${notice.severity}: ${notice.message}`);
    }
  },
});

export const db = drizzle(sql, { schema });

export async function checkDatabase(): Promise<boolean> {
  try {
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function closeDatabase(): Promise<void> {
  await sql.end();
}
