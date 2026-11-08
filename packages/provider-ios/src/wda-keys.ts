/**
 * A key (with modifiers) as W3C key actions for WDA.
 *
 * Plain arrows don't move VoiceOver; its keyboard commands use the VO modifier
 * Control+Option (VO+→ next item, VO+Space activate, VO+H home) — verified on an
 * iPhone 17 with WDA key actions. So modifiers are pressed around the key, in order.
 */
export const SPECIAL_KEYS: Record<string, string> = {
  backspace: '', tab: '', return: '', enter: '',
  escape: '', space: '', delete: '',
  left: '', up: '', right: '', down: '',
};

const MODIFIERS: Record<string, string> = { shift: '', ctrl: '', alt: '' };

export type KeyAction = { type: 'keyDown' | 'keyUp'; value: string };

export function keyActions(key: string, modifiers: unknown = []): KeyAction[] {
  const char = SPECIAL_KEYS[key] ?? key;
  const mods = (Array.isArray(modifiers) ? modifiers : [])
    .map((m) => MODIFIERS[String(m)])
    .filter((m): m is string => Boolean(m));
  const unique = [...new Set(mods)];
  return [
    ...unique.map((value) => ({ type: 'keyDown' as const, value })),
    { type: 'keyDown', value: char },
    { type: 'keyUp', value: char },
    ...unique.reverse().map((value) => ({ type: 'keyUp' as const, value })),
  ];
}
