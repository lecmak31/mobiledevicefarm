/**
 * Failed device release.
 *
 * Leaving the phone screen no longer waits for the release (cleanup takes ~2s and
 * nobody needs to watch it), so a failure has nowhere to show — the control screen
 * is already gone. We stash it here and show it on the device list, where the user
 * is now looking and would see their phone still busy anyway. Deliberately a plain
 * module, not a React context: the write happens outside the component tree, after
 * the screen that requested the release has unmounted.
 */

let failed: string | null = null;

export function saveFailedRelease(serial: string): void {
  failed = serial;
}

/**
 * Peek without side effects.
 *
 * Separate from clearing because the screen reads this on first render, and React
 * strict mode calls init functions twice — a read that also cleared would lose the
 * message on the second call.
 */
export function peekFailedRelease(): string | null {
  return failed;
}

/** The message should show once — on the next return to the list. */
export function clearFailedRelease(): void {
  failed = null;
}
