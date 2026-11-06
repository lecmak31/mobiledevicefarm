import type {
  Rect, UiNode, Severity, Violation, AuditContext, Rule, AuditResult, Bitmap,
} from '@mdf/shared/a11y-audit';

/**
 * Android input adapter for the SHARED accessibility-audit engine
 * (`@mdf/shared/a11y-audit`): parses the `uiautomator dump` tree (XML) into
 * normalized `UiNode[]`. Rules, contrast, and the PNG decoder live in shared —
 * only the Android-specific part stays here (the XML format, UiAutomator
 * attributes). We re-export the rest so `api.ts` and the tests keep a single
 * import point as before.
 */

export type { Rect, UiNode, Severity, Violation, AuditContext, Rule, AuditResult, Bitmap };
export {
  elementName, RULES, MIN_TARGET_DP, audit, auditDiff,
  decodePng, luminance, contrastRatio, contrastInRegion,
} from '@mdf/shared/a11y-audit';

// ————————————————————————————— tree dump (XML) —————————————————————————————

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&#10;': '\n',
};

function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#10);/g, (m) => ENTITIES[m] ?? m);
}

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decode(m[1]) : '';
}

function flag(tag: string, name: string): boolean {
  return attr(tag, name) === 'true';
}

function parseRect(record: string): Rect {
  const m = record.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!m) return { x1: 0, y1: 0, x2: 0, y2: 0 };
  return { x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4] };
}

/**
 * A flat list of nodes with the parent preserved. Without the parent there's no
 * answering the audit's most important question: whether a clickable container
 * has anything beneath it that the reader will announce. The container itself is
 * sometimes empty, and that's fine as long as a child carries text.
 */
export function parseTree(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  const stack: number[] = [];
  const tags = xml.match(/<node\b[^>]*>|<\/node>/g) ?? [];

  for (const tag of tags) {
    if (tag === '</node>') {
      stack.pop();
      continue;
    }
    const selfClosing = tag.endsWith('/>');
    nodes.push({
      className: attr(tag, 'class'),
      package: attr(tag, 'package'),
      text: attr(tag, 'text').trim(),
      description: attr(tag, 'content-desc').trim(),
      hint: attr(tag, 'hint').trim(),
      id: attr(tag, 'resource-id'),
      clickable: flag(tag, 'clickable'),
      longClickable: flag(tag, 'long-clickable'),
      focusable: flag(tag, 'focusable'),
      password: flag(tag, 'password'),
      enabled: flag(tag, 'enabled'),
      rect: parseRect(attr(tag, 'bounds')),
      parent: stack.length ? stack[stack.length - 1] : -1,
    });
    if (!selfClosing) stack.push(nodes.length - 1);
  }

  return nodes;
}
