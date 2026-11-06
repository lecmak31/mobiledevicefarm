/**
 * Expired/ended phone session.
 *
 * When the provider closes the stream (code 4001 — release or idle timeout) the
 * control and preview screens are already gone, so we stash the message here and
 * show it on the device list instead (like `release-failure.ts`). A plain module,
 * not a React context, because the write happens as the screen unmounts, outside
 * the component tree.
 */

let expiredList: string | null = null;

export function markSessionExpired(serial: string): void {
  expiredList = serial;
}

/** Peek without side effects — the screen reads this on first render. */
export function peekSessionExpired(): string | null {
  return expiredList;
}

/** The message shows once, on the next return to the list. */
export function clearSessionExpired(): void {
  expiredList = null;
}
