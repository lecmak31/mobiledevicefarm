export class WdaCommandError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

/** A command refusal doesn't mean the session expired — replaying it loses the
 * original error cause and needlessly aborts the remaining actions. */
export async function postWdaCommand(options: {
  baseUrl: string;
  path: string;
  body: unknown;
  session: () => Promise<string | null>;
  resetSession: () => void;
}): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await options.session();
    if (!id) throw new Error('No WDA session');
    const response = await fetch(`${options.baseUrl}/session/${id}${options.path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body ?? {}), signal: AbortSignal.timeout(8000),
    });
    const text = await response.text();
    let data: { status?: number; value?: { error?: string; message?: string } } = {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') data = parsed;
    } catch { /* WDA/proxy may return plain text. */ }
    if (response.ok && !data.value?.error && (!data.status || data.status === 0)) return data;
    const error = new WdaCommandError(response.status, data.value?.error,
      data.value?.message || text || `WDA ${options.path}: HTTP ${response.status}`);
    const expired = data.value?.error === 'invalid session id' || data.status === 6;
    if (!expired) throw error;
    options.resetSession();
    if (attempt === 1) throw error;
  }
  throw new Error('No WDA session');
}

/** iOS can refuse rotation (e.g. SpringBoard) even with a healthy WDA. */
export function isRotationRefused(error: unknown): boolean {
  return error instanceof WdaCommandError && error.message.includes('Unable To Rotate Device');
}

/**
 * iOS refused to open a URL because nothing handles it (e.g. an app link without
 * the app) — LaunchServices' error, which used to reach the user verbatim.
 */
export function isUrlNotHandled(error: unknown): boolean {
  return error instanceof Error && error.message.includes('LSApplicationWorkspaceErrorDomain');
}
