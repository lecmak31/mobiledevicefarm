import { useState } from 'react';
import type { PublicInfo } from '../../lib/api.js';
import { useT } from '../../lib/i18n/index.js';

/**
 * Farm announcement — planned work, shutdown, info.
 *
 * Shown before and after login: before, so someone hitting a farm down for
 * maintenance learns it from the login screen rather than a failed attempt; after,
 * because a planned shutdown matters most to whoever is working on a phone. The
 * level drives the color and whether it can be dismissed — `critical` stays, since
 * a shutdown in ten minutes shouldn't be dismissed with one click and forgotten.
 * Dismissal is remembered by CONTENT, not the fact of dismissal, so a changed
 * message reappears; the record lives only as long as the tab.
 */

const COLOR_SET = {
  info: 'bg-info-surface border-info-border text-info-content',
  warning: 'bg-warn-surface border-warn-border text-warn-content',
  critical: 'bg-danger-surface border-danger-border text-danger-content',
} as const;

function rememberedDismiss(content: string): boolean {
  try {
    return sessionStorage.getItem(dismissKey(content)) === '1';
  } catch {
    // Private window or blocked site data — show it.
    return false;
  }
}

function dismissKey(content: string): string {
  // The content itself can be long; a hash is enough to tell messages apart.
  let shortcut = 0;
  for (let i = 0; i < content.length; i++) {
    shortcut = (shortcut * 31 + content.charCodeAt(i)) | 0;
  }
  return `mdf.announcement.dismissed:${shortcut}`;
}

export default function Announcement({
  info,
  variant = 'pasek',
}: {
  info: PublicInfo | null;
  /**
   * `pasek` spans the full width under the header; `karta` sits above the login
   * form, where a full-width bar would look like a page failure rather than a
   * message.
   */
  variant?: 'pasek' | 'karta';
}) {
  const t = useT();
  const message = info?.announcement ?? null;
  /**
   * We check dismissal at render time, not in the state's initial value.
   *
   * The announcement comes from the network, so on first render `info` is still
   * empty — an initial value computed then always came out "not dismissed" and the
   * bar returned after every page refresh despite the session record. State holds
   * only what was dismissed in this window; the rest is a read.
   */
  const [dismissedNow, setDismissedNow] = useState<string[]>([]);

  if (!message) return null;
  const dismissed =
    dismissedNow.includes(message.text) || rememberedDismiss(message.text);
  if (dismissed) return null;

  const dismissible = message.level !== 'critical';

  function close() {
    if (!message) return;
    try {
      sessionStorage.setItem(dismissKey(message.text), '1');
    } catch {
      // Without the write the message returns on the next visit — nothing worse.
      // The state below hides it in this window anyway.
    }
    setDismissedNow((previous) => [...previous, message.text]);
  }

  return (
    <div
      role="status"
      className={`flex items-start gap-3 border px-4 py-2 text-sm ${COLOR_SET[message.level]} ${
        variant === 'pasek' ? 'border-x-0 border-t-0' : 'mb-4 rounded-lg shadow-lg'
      }`}
    >
      <p className="flex-1 whitespace-pre-line">{message.text}</p>
      {dismissible && (
        <button
          type="button"
          onClick={close}
          aria-label={t('announcement.dismiss')}
          className="flex-shrink-0 text-lg leading-none opacity-70 hover:opacity-100"
        >
          &times;
        </button>
      )}
    </div>
  );
}
