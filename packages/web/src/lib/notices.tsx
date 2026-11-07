import { useEffect, useState } from 'react';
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
interface Notice {
  id: number;
  tone: Tone;
  text: string;
  detail?: string;
}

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
  const notice: Notice = { id: nextId++, tone, text, detail };
  items = [...items.slice(-2), notice]; // at most three on screen
  emit();
  setTimeout(() => dismissNotice(notice.id), tone === 'error' ? 8000 : 4000);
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

export function Notices() {
  const t = useT();
  const [list, setList] = useState<Notice[]>(items);

  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);

  if (list.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {list.map((n) => (
        <div
          key={n.id}
          role={n.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
            n.tone === 'error'
              ? 'border-danger-border bg-danger-surface text-danger-content'
              : 'border-ok-border bg-ok-surface text-ok-content'
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium">{n.text}</p>
            {n.detail && <p className="mt-0.5 break-words text-xs opacity-90">{n.detail}</p>}
          </div>
          <button
            type="button"
            onClick={() => dismissNotice(n.id)}
            aria-label={t('common.close')}
            className="-mr-1 rounded px-1 text-base leading-none opacity-70 hover:opacity-100"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
