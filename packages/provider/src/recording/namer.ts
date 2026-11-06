/**
 * Name the element under a touch.
 *
 * Maps a normalized coordinate (0..1 from the browser) onto the UI tree and
 * describes the element it landed on. Uses the same parser as the accessibility
 * audit (`parseTree`), so it understands a plain `uiautomator dump` from any
 * farm phone — whether the tree came from a lazy dump or the daemon (phase 2b).
 *
 * Pure function: tree + point → description or `null`. No network, no phone, so
 * it's testable against sample XML.
 */

import { parseTree, elementName, type UiNode, type Rect } from '../android/a11y-audit.js';

/** Element rectangle normalized to 0..1 (like action coordinates). */
export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ElementDescription {
  resourceId?: string;
  text?: string;
  description?: string;
  className?: string;
  /** Single-line human-readable name — e.g. "Button (login)". */
  name: string;
  /** Password field — text typed into it must be hidden in the log. */
  password?: boolean;
  /** Text field (EditText) — signals that typing will follow. */
  textField?: boolean;
  /** App package under the touch — which app/screen the tap landed in. */
  package?: string;
  /** Field hint — says what the field is for, even when empty. */
  hint?: string;
  /** Set ONLY when the control was disabled — a trace of tapping a dead element. */
  enabled?: boolean;
  /** Rectangle of the hit element (0..1) — what was actually touched and how big. */
  rect?: NormalizedRect;
}

/**
 * Screen size comes from the tree itself (the largest corner), not a separate
 * parameter: `uiautomator dump` reports bounds in pixels of the current
 * orientation, so deriving it from the tree always matches that tree — even
 * after the phone is rotated.
 */
function screenSize(nodes: UiNode[]): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const w of nodes) {
    if (w.rect.x2 > width) width = w.rect.x2;
    if (w.rect.y2 > height) height = w.rect.y2;
  }
  return { width, height };
}

function field(p: Rect): number {
  return Math.max(0, p.x2 - p.x1) * Math.max(0, p.y2 - p.y1);
}

function contains(p: Rect, x: number, y: number): boolean {
  return x >= p.x1 && x <= p.x2 && y >= p.y1 && y <= p.y2;
}

/** Whether the element says something on its own — enough to name it for a human. */
function labeled(w: UiNode): boolean {
  return Boolean(w.id || w.text || w.description);
}

/** Whether it's an input field — a password field or a plain EditText. */
function isField(w: UiNode): boolean {
  return w.password || /edittext/i.test(w.className);
}

/**
 * Nearest ancestor (or the element itself) that can be named: it has a label
 * or is clickable. A touch often lands on a bare `TextView` inside a button —
 * only the container carries the `resource-id` and the meaning.
 */
function targetFromContainer(nodes: UiNode[], i: number): UiNode {
  const target = nodes[i];
  // An input field stays itself even without a label: for password redaction
  // what matters is that we hit a field, not what it's called.
  if (labeled(target) || isField(target)) return target;
  for (let r = target.parent; r >= 0; r = nodes[r].parent) {
    const ancestor = nodes[r];
    if (labeled(ancestor) || ancestor.clickable) return ancestor;
  }
  return target;
}

function shortClass(className: string): string {
  return className.split('.').pop() || className;
}

/**
 * Hit-test the tree. The smallest node containing the point is the most
 * specific; from it (or its labeled container) we build the description.
 */
export function describeHitElement(
  xml: string,
  xNorm: number,
  yNorm: number
): ElementDescription | null {
  const nodes = parseTree(xml);
  if (nodes.length === 0) return null;

  const { width, height } = screenSize(nodes);
  if (!width || !height) return null;

  const px = Math.round(xNorm * width);
  const py = Math.round(yNorm * height);

  let best = -1;
  let smallestField = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i].rect;
    const pow = field(p);
    if (pow <= 0 || !contains(p, px, py)) continue;
    if (pow < smallestField) {
      smallestField = pow;
      best = i;
    }
  }
  if (best < 0) return null;

  const w = targetFromContainer(nodes, best);
  // A touch on empty background lands at best on a bare container with no label
  // and no clickability. A "FrameLayout" name is noise — better to give none
  // and keep just the coordinate trace. An input field stays despite the missing
  // label: we must know a field was touched (and whether it's a password).
  if (!labeled(w) && !w.clickable && !isField(w)) return null;

  return {
    resourceId: w.id || undefined,
    // Password-field text never reaches the log — even if the dump carried it.
    text: w.password ? undefined : w.text || undefined,
    description: w.description || undefined,
    className: shortClass(w.className) || undefined,
    name: elementName(w),
    package: w.package || undefined,
    hint: w.hint || undefined,
    // Only when disabled: tapping an active element is the norm, no need to
    // clutter every entry with "enabled: true".
    ...(w.enabled ? {} : { enabled: false }),
    rect: normalize(w.rect, width, height),
    ...(w.password ? { password: true } : {}),
    ...(isField(w) ? { textField: true } : {}),
  };
}

/** Rectangle in tree pixels → 0..1 relative to the screen size from that tree. */
function normalize(p: Rect, width: number, height: number): NormalizedRect {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    x: r(p.x1 / width),
    y: r(p.y1 / height),
    w: r((p.x2 - p.x1) / width),
    h: r((p.y2 - p.y1) / height),
  };
}
