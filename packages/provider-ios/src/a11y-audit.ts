import { RULES, audit, type UiNode, type Bitmap, type AuditResult } from '@mdf/shared/a11y-audit';

/**
 * iOS input adapter for the SHARED accessibility-audit engine
 * (`@mdf/shared/a11y-audit`): builds normalized `UiNode[]` from the WDA
 * `/source?format=json` tree (XCUITest). Rules, contrast and PNG decoder live in shared.
 *
 * Differences vs Android, so we skip some rules:
 *  - `pole-z-opisem` — a TalkBack quirk (EditText reads the value, not the description).
 *    On iOS VoiceOver reads `label`, so a labelled field is fine, not a warning.
 *  - `klikalny-bez-fokusa` — iOS has no Android `focusable`; VoiceOver focus works
 *    differently, so synthesizing it would only add noise.
 * WDA exposes no `clickable`/`focusable`, so we synthesize them from the element type.
 * WDA rect is in POINTS, so `density=160` (perDp=1) — target threshold in points.
 */

const SKIPPED_RULES = new Set(['pole-z-opisem', 'klikalny-bez-fokusa']);
const IOS_RULES = RULES.filter((r) => !SKIPPED_RULES.has(r.name));

/** XCUIElement types we treat as clickable (WDA doesn't report this). */
const INTERACTIVE =
  /Button|Cell|Link|Switch|SegmentedControl|Slider|Stepper|MenuItem|Tab|CheckBox|RadioButton|PopUpButton|DisclosureTriangle/;

interface WdaNode {
  type?: string;
  name?: string;
  label?: string;
  value?: unknown;
  placeholderValue?: unknown;
  rect?: { x?: number; y?: number; width?: number; height?: number };
  isVisible?: string | boolean;
  visible?: string | boolean;
  isEnabled?: string | boolean;
  enabled?: string | boolean;
  isAccessible?: string | boolean;
  accessible?: string | boolean;
  children?: WdaNode[];
}

/** WDA returns flags sometimes as bool, sometimes as "true"/"false" — normalize. */
function bool(v: unknown, defaults: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true' || v === '1';
  return defaults;
}

/** Flattens the WDA tree into `UiNode[]`, preserving the parent (like Android's parseTree). */
export function buildNodes(root: WdaNode | null | undefined): UiNode[] {
  const nodes: UiNode[] = [];
  const visit = (n: WdaNode, parent: number): void => {
    const kind = typeof n.type === 'string' ? n.type : '';
    const role = kind.replace(/^XCUIElementType/, ''); // 'Button', 'TextField', 'Image'…
    const label = typeof n.label === 'string' ? n.label : '';
    const value = typeof n.value === 'string' ? n.value : '';
    const placeholder = typeof n.placeholderValue === 'string' ? n.placeholderValue : '';
    const isText = /StaticText|TextView/.test(role);
    const isField = /TextField|SearchField/.test(role); // fields use the field rules, not the "brak-etykiety" rule
    const visible = bool(n.isVisible ?? n.visible, true);
    const r = n.rect ?? {};
    const x = Number(r.x ?? 0), y = Number(r.y ?? 0), w = Number(r.width ?? 0), h = Number(r.height ?? 0);
    const idx = nodes.length;
    nodes.push({
      className: role,
      package: '',
      // Visible text (for contrast/truncation): text fields and labels; the rest from value.
      text: isText ? value || label : value,
      description: label, // VoiceOver label (equivalent of content-desc)
      hint: placeholder,
      id: typeof n.name === 'string' ? n.name : '',
      clickable: INTERACTIVE.test(role) && !isField,
      longClickable: false,
      focusable: bool(n.isAccessible ?? n.accessible, false) || INTERACTIVE.test(role),
      password: role.includes('SecureTextField'),
      enabled: bool(n.isEnabled ?? n.enabled, true),
      // Invisible → zero rect so `widoczny()` rejects it (but the label still
      // counts toward the parent subtree's label).
      rect: visible ? { x1: x, y1: y, x2: x + w, y2: y + h } : { x1: 0, y1: 0, x2: 0, y2: 0 },
      parent: parent,
    });
    for (const c of n.children ?? []) visit(c, idx);
  };
  if (root) visit(root, -1);
  return nodes;
}

/** iOS screen audit: WDA tree + screenshot → violations (subset of rules, points=dp). */
export function auditScreen(nodes: UiNode[], image: Bitmap | null): AuditResult {
  return audit({ nodes: nodes, density: 160, image: image, platform: 'ios' }, IOS_RULES);
}
