export interface IosSimSummary {
  slots: { slot: number; present: boolean; state: string; operator: string | null; type: 'physical' | 'esim' | 'unknown' }[];
  hasCard: boolean;
}
function status(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const suffix = value.replace(/^kCTSIMSupportSIMStatus/, '');
  return ({ Ready: 'READY', Loaded: 'LOADED', NotInserted: 'ABSENT', PINLocked: 'PIN_REQUIRED',
    PUKLocked: 'PUK_REQUIRED', NetworkLocked: 'NETWORK_LOCKED' } as Record<string, string>)[suffix] ?? null;
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function operator(data: Record<string, unknown>): string | null {
  const name = data.CarrierName ?? data.CarrierBundleName;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}
function kind(data: Record<string, unknown>): 'physical' | 'esim' | 'unknown' {
  if (data.IsEmbedded === true || data.IsEmbedded === 'true') return 'esim';
  if (data.IsEmbedded === false || data.IsEmbedded === 'false') return 'physical';
  return 'unknown';
}

/** A missing physical tray doesn't rule out eSIM. A missing read stays unknown,
 * and explicit per-card statuses take precedence over the aggregate status. */
export function iosSimSummary(data: Record<string, unknown>): IosSimSummary | null {
  const global = status(data.SIMStatus);
  const carriers = Array.isArray(data.CarrierBundleInfoArray)
    ? data.CarrierBundleInfoArray.map(record).filter((item): item is Record<string, unknown> => item !== null) : [];
  const explicit = carriers.filter(item => status(item.SIMStatus) !== null);
  if (explicit.length) {
    const slots = explicit.map((item, slot) => ({ slot, present: status(item.SIMStatus) !== 'ABSENT',
      state: status(item.SIMStatus)!, operator: operator(item), type: kind(item) }));
    return { slots, hasCard: slots.some(item => item.present) };
  }
  if (!global) return null;
  if (global === 'ABSENT') return { slots: [], hasCard: false };
  // A carrier bundle alone doesn't prove another card is active; without per-card
  // statuses we show only the phone's confirmed aggregate state.
  const carrier = carriers.length === 1 ? carriers[0] : data;
  return { slots: [{ slot: 0, present: true, state: global,
    operator: operator(carrier) ?? operator(data), type: kind(carrier) }], hasCard: true };
}
