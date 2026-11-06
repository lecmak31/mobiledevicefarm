import type { ChildProcess } from 'node:child_process';

/** A successful start requires a WDA response, not just launching xcodebuild. */
export async function waitForWda(
  url: string,
  budget: number,
  proc?: Pick<ChildProcess, 'exitCode' | 'signalCode'>
): Promise<void> {
  const deadline = Date.now() + budget;
  while (Date.now() < deadline) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(3000) })
      .then((r) => r.ok).catch(() => false);
    if (ok) return;
    if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
      throw new Error(`WDA process exited before startup (code: ${proc.exitCode}, signal: ${proc.signalCode})`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`WDA did not respond on /status within ${Math.round(budget / 1000)} s`);
}
