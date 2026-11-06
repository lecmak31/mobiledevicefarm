import { readFileSync } from 'node:fs';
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

function readEnv(): Record<string, string> {
  const text = readFileSync(path.join(ROOT, '.env'), 'utf8');
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

export const env = readEnv();
export const API = `http://localhost:${env.PORT ?? '28001'}/api/v1`;
export const WEB = `http://localhost:${env.WEB_PORT ?? '28000'}`;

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

export async function adminToken(): Promise<string> {
  return login(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
}

/** Whether the farm responds at all — without this every test lies about the cause. */
export async function farmUp(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${env.PORT ?? '28001'}/healthz`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Password for test accounts.
 *
 * Must pass the farm's policy (min. 12 chars, not on the obvious list), since we
 * create accounts via the same route the admin uses in the UI.
 */
export const TEST_PASSWORD = 'E2eScenariusz2026!';
