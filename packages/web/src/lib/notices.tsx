import { useEffect, useRef, useState } from 'react';
import { useT } from './i18n/index.js';

/**
 * In-app notifications instead of the browser's `alert()`.
 *
 * `alert()` was unstyled, blocked the page (the phone preview froze behind it) and
 * showed only a generic sentence. These follow the app's palette, stay out of the
 * way, and add the server's own (translated) reason when there is one.
 *
 * Callable from anywhere — a tiny module-level store, rendered once by <Notices />.
 */

type Tone = 'error' | 'info';
export interface Notice {
  id: number;
  tone: Tone;
  text: string;
  detail?: string;
  /** How many times the same notice was raised while on screen. */
  count: number;
}

/** Visible time; paused while the pointer or keyboard focus is on the notice. */
export const NOTICE_MS: Record<Tone, number> = { error: 8000, info: 4000 };
const MAX_ON_SCREEN = 3;

let items: Notice[] = [];
let nextId = 1;
const listeners = new Set<(list: Notice[]) => void>();

function emit() {
  for (const listener of listeners) listener(items);
}

export function dismissNotice(id: number) {
  items = items.filter((n) => n.id !== id);
  emit();
}

function push(tone: Tone, text: string, detail?: string) {
  // The same failure clicked five times is one notice "×5", not a stack of five.
  const same = items.find((n) => n.tone === tone && n.text === text && n.detail === detail);
  const notice: Notice = { id: nextId++, tone, text, detail, count: (same?.count ?? 0) + 1 };
  items = [...items.filter((n) => n !== same), notice].slice(-MAX_ON_SCREEN);
  emit();
}

/** The API error's message is already translated from its code — worth showing. */
function reasonOf(err: unknown, text: string): string | undefined {
  const e = err as { status?: unknown; message?: unknown } | undefined;
  if (!e || typeof e.status !== 'number' || typeof e.message !== 'string') return undefined;
  return e.message && e.message !== text ? e.message : undefined;
}

export function notifyError(text: string, err?: unknown) {
  push('error', text, reasonOf(err, text));
}

export function notifyInfo(text: string) {
  push('info', text);
}

/** Tests only: module state outlives a single render. */
export function resetNotices() {
  items = [];
  emit();
}

function NoticeItem({ notice }: { notice: Notice }) {
  const t = useT();
  const [paused, setPaused] = useState(false);
  const remaining = useRef(NOTICE_MS[notice.tone]);

  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => dismissNotice(notice.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused, notice.id]);

  return (
    <div
      role={notice.tone === 'error' ? 'alert' : undefined}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
        notice.tone === 'error'
          ? 'border-danger-border bg-danger-surface text-danger-content'
          : 'border-ok-border bg-ok-surface text-ok-content'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {notice.text}
          {notice.count > 1 && <span className="ml-1 opacity-75">×{notice.count}</span>}
        </p>
        {notice.detail && <p className="mt-0.5 break-words text-xs opacity-90">{notice.detail}</p>}
      </div>
      <button
        type="button"
        onClick={() => dismissNotice(notice.id)}
        aria-label={t('common.close')}
        className="-mr-1 rounded px-1 text-base leading-none opacity-70 hover:opacity-100"
      >
        ×
      </button>
    </div>
  );
}

export function Notices() {
  const [list, setList] = useState<Notice[]>(items);

  useEffect(() => {
    listeners.add(setList);
    setList(items);
    return () => {
      listeners.delete(setList);
    };
  }, []);

  // Always mounted: a live region that appears together with its first message
  // is often not announced by screen readers. Full width on a phone, above the
  // home indicator; it lets clicks through where there is no notice.
  return (
    <div
      aria-live="polite"
      data-testid="notices"
      className="pointer-events-none fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-50 flex flex-col gap-2 sm:left-auto sm:w-80"
    >
      {list.map((n) => (
        <NoticeItem key={n.id} notice={n} />
      ))}
    </div>
  );
}
