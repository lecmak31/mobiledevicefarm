/**
 * Opening a URL on Android (`am start -a VIEW -d <url>`).
 *
 * The URL used to be pasted between single quotes as is: an apostrophe in a query
 * string broke the command, and `x'; reboot; '` ran a command on the phone.
 */

/** POSIX single-quoting: close the quote, emit an escaped quote, reopen. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function openUrlCommand(url: string): string {
  return `am start -a android.intent.action.VIEW -d ${shellQuote(url)}`;
}

/**
 * `am start` exits 0 even when nothing can open the URL; the reason is only in its
 * output. Returns that line, or null when the activity started.
 */
export function openUrlFailure(output: string): string | null {
  const line = output
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^Error:|unable to resolve Intent|No Activity found/i.test(l));
  return line ?? null;
}
