/**
 * Session action log — pure mapping of a control message to an entry.
 *
 * Control goes straight to the provider over the scrcpy socket (see
 * `worker.ts:handleInput`), so this is the only place that knows what the human
 * did on the phone. This file handles ONLY the mapping and format — no files,
 * no state — so it's testable without a phone. Opening and closing the file
 * lives in `registry.ts`.
 *
 * Phase 1: the action trace alone. The element name under the coordinate
 * (`element`) is added only by phase 2 (the dump daemon), so the field is
 * optional from the start.
 */

export interface RawAction {
  type: 'touch' | 'scroll' | 'key' | 'text';
  /** For `touch`: down/up. For `key`: down/up. */
  action?: string;
  /** Coordinates normalized to 0..1 — as they arrive from the browser. */
  x?: number;
  y?: number;
  scrollX?: number;
  scrollY?: number;
  keyCode?: number;
  text?: string;
  /** Hidden text (password field, or a field not confirmed as plain). */
  hidden?: boolean;
}

export interface ActionRecord extends RawAction {
  /** Sequential action number in the session — links the raw entry to the name added later. */
  id: number;
  /** Timestamp in ms (Date.now) — consistent with the rest of the session entries. */
  ts: number;
}

export interface RecordResult {
  filePath: string;
  sizeBytes: number;
  eventCount: number;
  truncated: boolean;
}

const GESTURE_TYPES = new Set(['touch', 'scroll', 'key', 'text']);

/**
 * scrcpy control message → log entry, or `null` when it isn't a trace of the
 * tester's work.
 *
 * We drop two things on purpose:
 *  1. `move` — the start and end of a touch are enough to tell a tap from a
 *     swipe; recording every motion frame would flood the log with hundreds of
 *     entries per gesture.
 *  2. non-gesture messages (panels, clipboard, rotation, screen power) — that's
 *     farm control, not what the human did in the app.
 */
export function fromControlMessage(msg: unknown): RawAction | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (typeof m.type !== 'string' || !GESTURE_TYPES.has(m.type)) return null;

  switch (m.type) {
    case 'touch':
      if (m.action === 'move') return null;
      return { type: 'touch', action: String(m.action ?? ''), x: quantize(m.x), y: quantize(m.y) };
    case 'scroll':
      return {
        type: 'scroll',
        x: quantize(m.x),
        y: quantize(m.y),
        scrollX: count(m.scrollX),
        scrollY: count(m.scrollY),
      };
    case 'key':
      return { type: 'key', action: String(m.action ?? 'down'), keyCode: count(m.keyCode) };
    case 'text':
      if (!m.text) return null;
      return { type: 'text', text: String(m.text) };
    default:
      return null;
  }
}

/** Three decimal places are enough for a 0..1 coordinate; the rest is noise. */
function quantize(v: unknown): number | undefined {
  return typeof v === 'number' ? Math.round(v * 1000) / 1000 : undefined;
}

function count(v: unknown): number | undefined {
  return typeof v === 'number' ? v : undefined;
}

/**
 * Click time with milliseconds (HH:MM:SS.mmm) in the local time of the phone
 * machine — more readable than the raw `ts` (epoch) when the log ends up in a
 * bug report. `ts` stays alongside, for machine sorting and diffs.
 */
export function formatTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/**
 * One NDJSON line. Output keys are ALWAYS English (the artifact is read by
 * testers and tools too); we map to them only here, at the write boundary.
 * `time` goes first (the most-looked-at field), next to the raw `ts`.
 * `undefined` fields drop out on their own.
 */
export function formatEntry(record: ActionRecord): string {
  const out: Record<string, unknown> = {
    time: formatTime(record.ts),
    id: record.id,
    ts: record.ts,
    type: record.type,
  };
  if (record.action !== undefined) out.action = record.action;
  if (record.x !== undefined) out.x = record.x;
  if (record.y !== undefined) out.y = record.y;
  if (record.scrollX !== undefined) out.scrollX = record.scrollX;
  if (record.scrollY !== undefined) out.scrollY = record.scrollY;
  if (record.keyCode !== undefined) out.keyCode = record.keyCode;
  if (record.text !== undefined) out.text = record.text;
  if (record.hidden !== undefined) out.hidden = record.hidden;
  return JSON.stringify(out) + '\n';
}

/** Element fields (the description of the hit view) to English keys. */
export function elementToEnglish(
  element: {
    resourceId?: string;
    text?: string;
    description?: string;
    className?: string;
    name?: string;
    password?: boolean;
    textField?: boolean;
    package?: string;
    hint?: string;
    enabled?: boolean;
    rect?: { x: number; y: number; w: number; h: number };
  }
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (element.resourceId !== undefined) out.resourceId = element.resourceId;
  if (element.text !== undefined) out.text = element.text;
  if (element.description !== undefined) out.description = element.description;
  if (element.className !== undefined) out.class = element.className;
  if (element.name !== undefined) out.name = element.name;
  if (element.package !== undefined) out.package = element.package;
  if (element.hint !== undefined) out.hint = element.hint;
  if (element.enabled === false) out.enabled = false;
  if (element.rect !== undefined) out.bounds = element.rect;
  if (element.password) out.password = true;
  if (element.textField) out.textField = true;
  return out;
}

/**
 * Enrichment line: the hit element's name attached to the action by `id`.
 * Same ordering and English keys as the action entry.
 */
export function formatElement(
  id: number,
  ts: number,
  element: Parameters<typeof elementToEnglish>[0]
): string {
  return (
    JSON.stringify({ time: formatTime(ts), id, ts, element: elementToEnglish(element) }) + '\n'
  );
}
