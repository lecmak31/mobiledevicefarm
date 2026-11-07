import { inflateSync } from 'node:zlib';

/**
 * Automated accessibility audit engine — SHARED by Android and iOS.
 *
 * Works on a normalized tree (`UiNode[]` with the parent kept) and an optional
 * screenshot (`Bitmap`), so it knows nothing about the platform beyond the
 * class/role name. The input adapter is per-platform: Android parses the
 * `uiautomator dump` XML (see `provider/src/android/a11y-audit.ts`), iOS builds
 * `UiNode[]` from the WDA `/source` tree (see `provider-ios/src/a11y-audit.ts`).
 * Both feed `audit()`.
 *
 * Known limits (so nobody takes this for more than it is):
 *  1. The tree doesn't always say whether an element is visible or what role/label
 *     it has — covered elements produce a false "missing label".
 *  2. Contrast is computed from pixels heuristically (two dominant colors) — on a
 *     gradient or a photo it can mislead, hence the lower weight of such results.
 *  3. WebView content is sparse in the tree.
 * The automation catches a fraction of barriers — the rest needs a human with a
 * screen reader.
 */

export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface UiNode {
  className: string;
  package: string;
  text: string;
  description: string;
  hint: string;
  id: string;
  clickable: boolean;
  longClickable: boolean;
  focusable: boolean;
  password: boolean;
  enabled: boolean;
  rect: Rect;
  /** Parent index in the flat list; -1 for the root. */
  parent: number;
}

export type Severity = 'error' | 'warning' | 'suspected';

export interface Violation {
  rule: string;
  severity: Severity;
  /** WCAG 2.2 criterion this relates to. */
  criterion: string;
  /** Polish sentence, kept for older clients; the UI renders `rule` + `params` in its own language. */
  description: string;
  /** Values the description is built from, for translation (e.g. `{ ratio: 2.9 }`). */
  params?: Record<string, string | number>;
  element: string;
  rect: Rect;
}

export interface AuditContext {
  nodes: UiNode[];
  /** Screen density in dpi — without it we can't convert pixels to dp. iOS: 160 (rect already in points). */
  density: number;
  image: Bitmap | null;
  /** Platform — decides role recognition (Android class vs XCUIElement type). */
  platform?: 'android' | 'ios';
}

export interface Rule {
  name: string;
  check(context: AuditContext): Violation[];
}

/** Element name to show a human — class without the package plus id. */
export function elementName(w: UiNode): string {
  const cssClass = w.className.split('.').pop() || w.className;
  const id = w.id.split('/').pop();
  return id ? `${cssClass} (${id})` : cssClass;
}

function label(w: UiNode): string {
  return w.text || w.description || w.hint;
}

/** Whether this is a text input field — by class/role name, per platform. */
function isTextField(w: UiNode, platform: 'android' | 'ios'): boolean {
  return platform === 'ios' ? w.className.includes('TextField') : w.className.includes('EditText');
}

/** Indices of the element and everything beneath it. */
function subtree(nodes: UiNode[], i: number): number[] {
  const result: number[] = [];
  const toVisit = [i];
  while (toVisit.length) {
    const current = toVisit.pop()!;
    result.push(current);
    for (let j = 0; j < nodes.length; j++) {
      if (nodes[j].parent === current) toVisit.push(j);
    }
  }
  return result;
}

/** All the text a screen reader will find in this element and beneath it. */
function subtreeLabel(nodes: UiNode[], i: number): string {
  return subtree(nodes, i)
    .map((j) => label(nodes[j]))
    .filter(Boolean)
    .join(' ')
    .trim();
}

function width(p: Rect): number {
  return p.x2 - p.x1;
}

function height(p: Rect): number {
  return p.y2 - p.y1;
}

function isVisible(w: UiNode): boolean {
  return width(w.rect) > 0 && height(w.rect) > 0;
}

function isInteractive(w: UiNode): boolean {
  return w.clickable || w.longClickable;
}

/** Whether any of the node's ancestors is in the given list. */
function hasAncestorAmong(nodes: UiNode[], i: number, list: number[]): boolean {
  for (let r = nodes[i].parent; r >= 0; r = nodes[r].parent) {
    if (list.includes(r)) return true;
  }
  return false;
}

// —————————————————————————————— rules ——————————————————————————————

/** Minimum touch target in dp — Android guideline, stricter than WCAG's 24 px. */
export const MIN_TARGET_DP = 48;

const JUNK = [
  'button', 'przycisk', 'image', 'obraz', 'obrazek', 'ikona', 'icon',
  'grafika', 'zdjecie', 'zdjęcie',
];

export const RULES: Rule[] = [
  {
    name: 'brak-etykiety',
    check: ({ nodes }) =>
      nodes
        .map((w, i) => ({ w, i }))
        .filter(
          ({ w, i }) =>
            isInteractive(w) && isVisible(w) && w.enabled && !subtreeLabel(nodes, i)
        )
        .map(({ w }) => ({
          rule: 'brak-etykiety',
          severity: 'error' as Severity,
          criterion: 'WCAG 1.1.1, 4.1.2',
          description: 'Element da się kliknąć, ale czytnik ekranu nie ma czego przeczytać — ani tekstu, ani opisu, ani pod nim.',
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    name: 'pole-bez-etykiety',
    check: ({ nodes, platform = 'android' }) =>
      nodes
        .filter(
          (w) =>
            isTextField(w, platform) && isVisible(w) && !w.description && !w.hint
        )
        .map((w) => ({
          rule: 'pole-bez-etykiety',
          severity: 'error' as Severity,
          criterion: 'WCAG 3.3.2',
          description: 'Pole do wpisywania bez opisu i bez podpowiedzi — po wpisaniu treści nie zostaje nic, co powie, czego dotyczy.',
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    /*
      Editable field with a `contentDescription` (ATF: EditableContentDescCheck).
      TalkBack on an EditText announces the TYPED text (the field value), not the
      screen-reader description — so a label stuffed into `contentDescription` is
      never read as the field name and disappears once content is typed. The right
      place is a hint or a label next to the field. Doesn't overlap with
      "pole-bez-etykiety": that one requires NO description, this one its presence.
      Android only (TalkBack behavior); skipped from the rule set on iOS.
    */
    name: 'pole-z-opisem',
    check: ({ nodes, platform = 'android' }) =>
      nodes
        .filter((w) => isTextField(w, platform) && isVisible(w) && !!w.description)
        .map((w) => ({
          rule: 'pole-z-opisem',
          severity: 'warning' as Severity,
          criterion: 'WCAG 4.1.2',
          description: `Pole ma opis dla czytnika „${w.description}", ale TalkBack na polu edytowalnym czyta wpisaną treść, nie opis — etykieta się nie ogłosi. Użyj podpowiedzi (hint) albo etykiety obok pola.`,
          params: { description: w.description },
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    name: 'maly-cel',
    check: ({ nodes, density }) => {
      const naDp = density / 160;
      return nodes
        .filter((w) => isInteractive(w) && isVisible(w) && w.enabled)
        .filter(
          (w) =>
            width(w.rect) / naDp < MIN_TARGET_DP ||
            height(w.rect) / naDp < MIN_TARGET_DP
        )
        .map((w) => ({
          rule: 'maly-cel',
          severity: 'warning' as Severity,
          criterion: 'WCAG 2.5.8',
          description: `Cel dotykowy ${Math.round(width(w.rect) / naDp)}×${Math.round(
            height(w.rect) / naDp
          )} dp, poniżej zalecanych ${MIN_TARGET_DP}×${MIN_TARGET_DP} dp.`,
          params: {
            width: Math.round(width(w.rect) / naDp),
            height: Math.round(height(w.rect) / naDp),
            min: MIN_TARGET_DP,
          },
          element: elementName(w),
          rect: w.rect,
        }));
    },
  },
  {
    name: 'duplikat-etykiety',
    check: ({ nodes }) => {
      const byLabel = new Map<string, number[]>();
      for (let i = 0; i < nodes.length; i++) {
        const w = nodes[i];
        if (!isInteractive(w) || !isVisible(w)) continue;
        const e = subtreeLabel(nodes, i).toLowerCase();
        if (!e) continue;
        byLabel.set(e, [...(byLabel.get(e) ?? []), i]);
      }

      const violations: Violation[] = [];
      for (const [e, indices] of byLabel) {
        if (indices.length < 2) continue;
        /*
          Nesting is not the same as a duplicate. A list row can be clickable
          together with its contents, so the same name appears twice in one
          branch — reporting both would count one thing twice. Only two separate
          places with the same name are a real problem.
        */
        const external = indices.filter((i) => !hasAncestorAmong(nodes, i, indices));
        if (external.length > 1) {
          violations.push(
            ...external.map((i) => ({
              rule: 'duplikat-etykiety',
              severity: 'warning' as Severity,
              criterion: 'WCAG 2.4.6',
              description: `Na ekranie jest ${external.length} klikalnych elementów o tej samej nazwie „${e}" — słuchając, nie da się ich rozróżnić.`,
              params: { count: external.length, label: e },
              element: elementName(nodes[i]),
              rect: nodes[i].rect,
            }))
          );
        } else if (indices.length > 1) {
          const i = external[0] ?? indices[0];
          violations.push({
            rule: 'klikalny-w-klikalnym',
            severity: 'warning' as Severity,
            criterion: 'WCAG 4.1.2',
            description: `Klikalny element zawiera drugi klikalny o tej samej nazwie „${e}" — czytnik ogłosi to dwa razy, a dotknięcie trafi w zależności od miejsca w co innego.`,
            params: { label: e },
            element: elementName(nodes[i]),
            rect: nodes[i].rect,
          });
        }
      }
      return violations;
    },
  },
  {
    name: 'etykieta-smieciowa',
    check: ({ nodes }) =>
      nodes
        .filter((w) => isInteractive(w) && isVisible(w))
        .filter((w) => {
          const e = label(w).toLowerCase();
          return !!e && JUNK.some((s) => e.split(/\s+/).includes(s));
        })
        .map((w) => ({
          rule: 'etykieta-smieciowa',
          severity: 'warning' as Severity,
          criterion: 'WCAG 1.1.1',
          description: `Nazwa „${label(w)}" powtarza rodzaj elementu — czytnik i tak ogłasza go sam, więc człowiek usłyszy „przycisk przycisk".`,
          params: { label: label(w) },
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    name: 'uciety-tekst',
    check: ({ nodes }) =>
      nodes
        .filter((w) => isVisible(w) && /(…|\.\.\.)\s*$/.test(w.text))
        .map((w) => ({
          rule: 'uciety-tekst',
          severity: 'warning' as Severity,
          criterion: 'WCAG 1.4.4, 1.4.10',
          description: `Napis „${w.text}" nie zmieścił się i został ucięty. Przy powiększonej czcionce zniknie go jeszcze więcej.`,
          params: { text: w.text },
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    name: 'klikalny-bez-fokusa',
    check: ({ nodes }) =>
      nodes
        .map((w, i) => ({ w, i }))
        .filter(({ w, i }) => {
          if (!isInteractive(w) || !isVisible(w) || !w.enabled) return false;
          /*
            A clickable container can be non-focusable and that's fine, as long as
            focus has somewhere to land: on itself, on something beneath it, or on
            an ancestor. Only the absence of all three means the spot can't be
            reached by keyboard or switch — though it can by touch.
          */
          if (w.focusable) return false;
          if (subtree(nodes, i).some((j) => nodes[j].focusable)) return false;
          for (let r = w.parent; r >= 0; r = nodes[r].parent) {
            if (nodes[r].focusable) return false;
          }
          return true;
        })
        .map(({ w }) => ({
          rule: 'klikalny-bez-fokusa',
          severity: 'warning' as Severity,
          criterion: 'WCAG 2.1.1',
          description: 'Element da się kliknąć, ale nie da się na nim ustawić fokusu — klawiatura i przełącznik go nie osiągną.',
          element: elementName(w),
          rect: w.rect,
        })),
  },
  {
    name: 'slaby-kontrast',
    check: ({ nodes, image }) => {
      if (!image) return [];
      return nodes
        .filter((w) => w.text && isVisible(w) && !w.password)
        .flatMap((w) => {
          const result = contrastInRegion(image, w.rect);
          if (!result || result.ratio >= 4.5) return [];
          return [
            {
              rule: 'slaby-kontrast',
              // Below 3:1 won't pass even as large text; between 3 and 4.5 it
              // depends on font size, which the tree doesn't provide.
              severity: (result.ratio < 3 ? 'error' : 'suspected') as Severity,
              criterion: 'WCAG 1.4.3',
              description: `Kontrast tekstu około ${result.ratio.toFixed(1)}:1 przy wymaganych 4,5:1 (3:1 dla dużego tekstu). Liczony z pikseli, więc na tle ze zdjęciem lub gradientem bywa mylący.`,
              params: { ratio: Math.round(result.ratio * 10) / 10 },
              element: elementName(w),
              rect: w.rect,
            },
          ];
        });
    },
  },
  {
    /*
      Non-text contrast (1.4.11): icons and graphics carrying meaning must have
      3:1 against their surroundings. We take only MEANINGFUL graphics (clickable
      or with a description); large images are skipped (photos/backgrounds →
      false alarm).
    */
    name: 'slaby-kontrast-ikony',
    check: ({ nodes, image }) => {
      if (!image) return [];
      const screenArea = image.width * image.height;
      return nodes
        .filter(
          (w) =>
            /image/i.test(w.className) &&
            isVisible(w) &&
            !w.text &&
            !w.password &&
            (isInteractive(w) || !!w.description)
        )
        .filter((w) => width(w.rect) * height(w.rect) <= screenArea * 0.25)
        .flatMap((w) => {
          const result = contrastInRegion(image, w.rect);
          if (!result || result.ratio >= 3) return [];
          return [
            {
              rule: 'slaby-kontrast-ikony',
              severity: 'warning' as Severity,
              criterion: 'WCAG 1.4.11',
              description: `Kontrast ikony około ${result.ratio.toFixed(1)}:1 przy wymaganych 3:1. Liczony z pikseli, więc na kolorowej grafice albo na zdjęciu bywa mylący.`,
              params: { ratio: Math.round(result.ratio * 10) / 10 },
              element: elementName(w),
              rect: w.rect,
            },
          ];
        });
    },
  },
];

export interface AuditResult {
  violations: Violation[];
  /** How many nodes we inspected — without it the violation count means nothing. */
  elementsChecked: number;
  withContrast: boolean;
}

export function audit(context: AuditContext, rules: Rule[] = RULES): AuditResult {
  const violations = rules.flatMap((r) => r.check(context));
  const order: Record<Severity, number> = { error: 0, warning: 1, suspected: 2 };
  violations.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      a.rule.localeCompare(b.rule) ||
      a.rect.y1 - b.rect.y1
  );
  return {
    violations,
    elementsChecked: context.nodes.length,
    withContrast: context.image !== null,
  };
}

// ————————————————————————————— contrast —————————————————————————————

export interface Bitmap {
  width: number;
  height: number;
  /** RGBA, four bytes per pixel. */
  pixels: Uint8Array;
}

/**
 * PNG decoder on the built-in `zlib`. `screencap -p` (Android) and WDA
 * `/screenshot` (iOS) produce an 8-bit non-interlaced PNG — we handle exactly that.
 */
export function decodePng(data: Buffer): Bitmap | null {
  if (data.length < 8 || data.readUInt32BE(0) !== 0x89504e47) return null;

  let pos = 8;
  let pngWidth = 0;
  let pngHeight = 0;
  let colorType = -1;
  let depth = 0;
  let interlace = 0;
  const blocks: Buffer[] = [];

  while (pos + 8 <= data.length) {
    const length = data.readUInt32BE(pos);
    const kind = data.toString('latin1', pos + 4, pos + 8);
    const content = data.subarray(pos + 8, pos + 8 + length);
    if (kind === 'IHDR') {
      pngWidth = content.readUInt32BE(0);
      pngHeight = content.readUInt32BE(4);
      depth = content[8];
      colorType = content[9];
      interlace = content[12];
    } else if (kind === 'IDAT') {
      blocks.push(content);
    } else if (kind === 'IEND') {
      break;
    }
    pos += 12 + length;
  }

  if (depth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels || !pngWidth || !pngHeight) return null;

  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(blocks));
  } catch {
    return null;
  }

  const row = pngWidth * channels;
  if (raw.length < (row + 1) * pngHeight) return null;

  const pixelData = new Uint8Array(pngWidth * pngHeight * 4);
  const prev = new Uint8Array(row);
  const current = new Uint8Array(row);

  for (let y = 0; y < pngHeight; y++) {
    const start = y * (row + 1);
    const filterType = raw[start];
    for (let i = 0; i < row; i++) {
      const x = raw[start + 1 + i];
      const a = i >= channels ? current[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let value: number;
      switch (filterType) {
        case 0: value = x; break;
        case 1: value = x + a; break;
        case 2: value = x + b; break;
        case 3: value = x + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          value = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: return null;
      }
      current[i] = value & 0xff;
    }
    for (let x = 0; x < pngWidth; x++) {
      const source = x * channels;
      const target = (y * pngWidth + x) * 4;
      pixelData[target] = current[source];
      pixelData[target + 1] = current[source + 1];
      pixelData[target + 2] = current[source + 2];
      pixelData[target + 3] = channels === 4 ? current[source + 3] : 255;
    }
    prev.set(current);
  }

  return { width: pngWidth, height: pngHeight, pixels: pixelData };
}

/** Relative luminance per WCAG. */
export function luminance(r: number, g: number, b: number): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: number, b: number): number {
  const [lighter, darker] = a > b ? [a, b] : [b, a];
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Contrast within an element's bounds: the two most frequent colors as background
 * and text. Colors are counted coarsely (five bits per channel), because
 * anti-aliasing of letter edges produces hundreds of shades of one color.
 */
export function contrastInRegion(
  image: Bitmap,
  p: Rect
): { ratio: number; background: number; text: number } | null {
  const x1 = Math.max(0, p.x1);
  const y1 = Math.max(0, p.y1);
  const x2 = Math.min(image.width, p.x2);
  const y2 = Math.min(image.height, p.y2);
  if (x2 - x1 < 2 || y2 - y1 < 2) return null;

  const counter = new Map<number, number>();
  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      const i = (y * image.width + x) * 4;
      const key =
        ((image.pixels[i] >> 3) << 10) |
        ((image.pixels[i + 1] >> 3) << 5) |
        (image.pixels[i + 2] >> 3);
      counter.set(key, (counter.get(key) ?? 0) + 1);
    }
  }

  const sorted = [...counter.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length < 2) return null;

  // Expanding five bits back to a full byte: `v << 3` would give 248 instead of
  // 255 for the maximum (white read as slightly gray, contrast understated).
  const perByte = (v: number) => (v << 3) | (v >> 2);
  const toLuminance = (key: number) =>
    luminance(perByte((key >> 10) & 31), perByte((key >> 5) & 31), perByte(key & 31));

  /*
    The background is the most frequent color, but the text is NOT the second most
    frequent — on a short label the second spot is taken by a shade of the
    background from anti-aliasing. We take the color farthest from the background
    among those that occupy at least a little area.
  */
  const background = toLuminance(sorted[0][0]);
  const field = (x2 - x1) * (y2 - y1);
  const threshold = Math.max(4, field * 0.01);
  const candidates = sorted
    .slice(1)
    .filter(([, count]) => count >= threshold)
    .map(([key]) => toLuminance(key));
  if (!candidates.length) return null;

  const text = candidates.reduce((best, l) =>
    contrastRatio(background, l) > contrastRatio(background, best) ? l : best
  );
  return { ratio: contrastRatio(background, text), background, text };
}

/**
 * What appeared after a settings change (e.g. font at 200%). Violations are
 * matched by rule and element, since bounds at a different font size are by
 * definition different.
 */
export function auditDiff(before: AuditResult, po: AuditResult): Violation[] {
  const known = new Set(before.violations.map((n) => `${n.rule}|${n.element}`));
  return po.violations.filter((n) => !known.has(`${n.rule}|${n.element}`));
}
