import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * E2E test helpers.
 *
 * We talk to a FARM that really runs, over the same HTTP the browser uses. No
 * dummies here — the point is to check that permissions, visibility and the UI
 * agree with each other in a real run.
 */

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '../..');

/**
 * Only the ports are read from `.env` — never credentials. The harness creates its
 * own `e2e-` accounts (see fixtures.ts), so a stale ADMIN_PASSWORD can't break it.
 */
function readPorts(): { PORT?: string; WEB_PORT?: string } {
  let text = '';
  try {
    text = readFileSync(path.join(ROOT, '.env'), 'utf8');
  } catch {
    // No .env — fall back to the default ports.
  }
  const out: { PORT?: string; WEB_PORT?: string } = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^(PORT|WEB_PORT)=(.*)$/);
    if (m) out[m[1] as 'PORT' | 'WEB_PORT'] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

const ports = readPorts();
const API_PORT = ports.PORT ?? '28001';
const WEB_PORT = ports.WEB_PORT ?? '28000';
export const API = `http://localhost:${API_PORT}/api/v1`;
export const WEB = `http://localhost:${WEB_PORT}`;

export interface Response<T = any> {
  status: number;
  body: T;
}

export async function api<T = any>(
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {}
): Promise<Response<T>> {
  const res = await fetch(`${API}${path}`, {
    method: method,
    headers: {
      // Header only when there's a body — empty JSON with the header is a
      // separate case, checked deliberately in a scenario below.
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    // GET and HEAD can't carry a body — scenarios sweep all methods with one
    // data set, so we filter that out here rather than in each test.
    ...(options.body !== undefined && method !== 'GET' && method !== 'HEAD'
      ? { body: JSON.stringify(options.body) }
      : {}),
  });

  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

export async function login(email: string, password: string): Promise<string> {
  const res = await api('POST', '/auth/login', { body: { email, password: password } });
  if (res.status !== 200 || !res.body?.accessToken) {
    throw new Error(`Login ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.accessToken;
}

/** Whether the farm responds at all — without this every test lies about the cause. */
export async function farmUp(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${API_PORT}/healthz`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * A fresh password for a test account.
 *
 * Random per account, so nothing reusable sits in the repo; long enough for the
 * farm's policy (min. 12 chars, not on the obvious list).
 */
export function testPassword(): string {
  return `E2e-${randomBytes(12).toString('base64url')}-9a`;
}
