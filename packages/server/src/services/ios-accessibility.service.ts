import { z } from 'zod';
import { providerBaseFor } from '../messaging/device-subscriber.js';
import { env } from '../config/env.js';
import { deviceUrl } from '../provider-url.js';

const stateSchema = z.object({ voiceOver: z.boolean(), changed: z.boolean().optional() });
export const iosAccessibilityChange = z.object({ voiceOver: z.boolean() }).strict();

export async function iosAccessibility(serial: string, change?: { voiceOver: boolean }) {
  const res = await fetch(`${deviceUrl(providerBaseFor(serial), serial)}/accessibility`, {
    ...(change ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) } : {}),
    signal: AbortSignal.timeout(22_000),
  });
  if (!res.ok) throw new Error(`Reading or changing VoiceOver: HTTP ${res.status}`);
  const state = stateSchema.parse(await res.json());
  if (change && state.voiceOver !== change.voiceOver) throw new Error('Unconfirmed VoiceOver state');
  return state;
}

export async function restoreIosAccessibility(serial: string, baseline: unknown): Promise<string[] | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;
  const parsed = iosAccessibilityChange.safeParse(baseline);
  // Without a baseline we don't turn off a reader that may have been needed before the session.
  if (!parsed.success) return null;
  try {
    const result = await iosAccessibility(serial, parsed.data);
    return result.changed ? ['voiceOver'] : [];
  } catch { return null; }
}
