import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  audit,
  auditDiff,
  decodePng,
  contrastInRegion,
  parseTree,
  contrastRatio,
  luminance,
  RULES,
  MIN_TARGET_DP,
  type UiNode,
} from '../src/android/a11y-audit.js';

/**
 * Automated screen check.
 *
 * The input has the shape of a real `uiautomator dump` from a farm phone:
 * attributes in the same order, entities in the text, self-closing tags next to
 * nested ones. The rules derive from it the things that can be decided
 * mechanically - and only those.
 */

const DENSITY = 450; // 48 dp = 135 px

function screen(...nodes: string[]): string {
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>`;
}

function node(attributes: Record<string, string>, children = ''): string {
  const a = Object.entries(attributes)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  return children ? `<node ${a}>${children}</node>` : `<node ${a} />`;
}

const BUTTON = {
  class: 'android.widget.Button',
  package: 'com.example.shop',
  text: '',
  'resource-id': 'com.example.shop:id/zaplac',
  'content-desc': '',
  hint: '',
  clickable: 'true',
  'long-clickable': 'false',
  focusable: 'true',
  password: 'false',
  enabled: 'true',
  bounds: '[100,200][400,400]',
};

function result(xml: string, image = null) {
  return audit({ nodes: parseTree(xml), density: DENSITY, image: image });
}

describe('View tree dump', () => {
  it('keeps the parent, to know what lies under an element', () => {
    const nodes = parseTree(
      screen(
        node({ ...BUTTON, bounds: '[0,0][100,100]' }, node({ ...BUTTON, text: 'Zapłać' }))
      )
    );
    expect(nodes).toHaveLength(2);
    expect(nodes[0].parent).toBe(-1);
    expect(nodes[1].parent).toBe(0);
  });

  it('decodes entities in text', () => {
    const nodes = parseTree(screen(node({ ...BUTTON, text: 'Kowalski &amp; syn &quot;A&quot;' })));
    expect(nodes[0].text).toBe('Kowalski & syn "A"');
  });

  it('reads bounds as numbers', () => {
    const nodes = parseTree(screen(node(BUTTON)));
    expect(nodes[0].rect).toEqual({ x1: 100, y1: 200, x2: 400, y2: 400 });
  });
});

describe('Rule: missing label', () => {
  it('reports a clickable element with nothing readable under it', () => {
    const n = result(screen(node(BUTTON))).violations.filter((x) => x.rule === 'brak-etykiety');
    expect(n).toHaveLength(1);
    expect(n[0].severity).toBe('error');
    expect(n[0].criterion).toContain('1.1.1');
  });

  it('stays silent when a child carries the text', () => {
    // A clickable container is sometimes empty, and that's fine - the reader announces the child.
    const xml = screen(
      node({ ...BUTTON, bounds: '[0,0][300,300]' }, node({ ...BUTTON, clickable: 'false', text: 'Zapłać' }))
    );
    expect(result(xml).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });

  it('accepts a screen-reader description alone, without visible text', () => {
    const xml = screen(node({ ...BUTTON, 'content-desc': 'Zapłać rachunek' }));
    expect(result(xml).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });

  it('does not report invisible or disabled elements', () => {
    const zeroSize = screen(node({ ...BUTTON, bounds: '[0,0][0,0]' }));
    const disabledNode = screen(node({ ...BUTTON, enabled: 'false' }));
    expect(result(zeroSize).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
    expect(result(disabledNode).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });
});

describe('Rule: touch target size', () => {
  it('measures in dp, not pixels', () => {
    // 134 px at 450 dpi is 47.6 dp - a hair too little.
    const tooSmall = screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][134,134]' }));
    const enough = screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][135,135]' }));
    expect(result(tooSmall).violations.filter((x) => x.rule === 'maly-cel')).toHaveLength(1);
    expect(result(enough).violations.filter((x) => x.rule === 'maly-cel')).toHaveLength(0);
  });

  it('states the size in the description, so it is clear how much is missing', () => {
    const n = result(screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][90,135]' }))).violations.find(
      (x) => x.rule === 'maly-cel'
    );
    expect(n?.description).toContain('32×48 dp');
    expect(n?.description).toContain(`${MIN_TARGET_DP}`);
  });
});

describe('Other tree rules', () => {
  it('flags two clickable elements with the same name', () => {
    const xml = screen(
      node({ ...BUTTON, text: 'Więcej', bounds: '[0,0][200,200]' }),
      node({ ...BUTTON, text: 'Więcej', bounds: '[0,300][200,500]' })
    );
    const n = result(xml).violations.filter((x) => x.rule === 'duplikat-etykiety');
    expect(n).toHaveLength(2);
    expect(n[0].description).toContain('więcej');
  });

  it('flags a label that repeats the element type', () => {
    const xml = screen(node({ ...BUTTON, 'content-desc': 'przycisk zapłać', bounds: '[0,0][200,200]' }));
    expect(result(xml).violations.filter((x) => x.rule === 'etykieta-smieciowa')).toHaveLength(1);
  });

  it('does not flag a name where the word is part of another word', () => {
    // "Iconography" is not "icon" - we split into words rather than matching a substring.
    const xml = screen(node({ ...BUTTON, 'content-desc': 'Ikonografia', bounds: '[0,0][200,200]' }));
    expect(result(xml).violations.filter((x) => x.rule === 'etykieta-smieciowa')).toHaveLength(0);
  });

  it('reports a text field without a description or hint', () => {
    const xml = screen(
      node({
        ...BUTTON,
        class: 'android.widget.EditText',
        clickable: 'false',
        text: 'wpisana treść',
        bounds: '[0,0][500,200]',
      })
    );
    const n = result(xml).violations.filter((x) => x.rule === 'pole-bez-etykiety');
    expect(n).toHaveLength(1);
    expect(n[0].criterion).toContain('3.3.2');
  });

  it('reports an editable field with contentDescription - TalkBack will not read it', () => {
    const xml = screen(
      node({
        ...BUTTON,
        class: 'android.widget.EditText',
        clickable: 'false',
        'content-desc': 'Numer konta',
        text: '',
        bounds: '[0,0][500,200]',
      })
    );
    const n = result(xml).violations.filter((x) => x.rule === 'pole-z-opisem');
    expect(n).toHaveLength(1);
    expect(n[0].criterion).toContain('4.1.2');
    expect(n[0].severity).toBe('warning');
    // Since the field HAS a description, "field without a label" stays silent - the rules don't overlap.
    expect(result(xml).violations.some((x) => x.rule === 'pole-bez-etykiety')).toBe(false);
  });

  it('does not flag a field described by a hint rather than contentDescription', () => {
    const xml = screen(
      node({
        ...BUTTON,
        class: 'android.widget.EditText',
        clickable: 'false',
        hint: 'Numer konta',
        text: '',
        bounds: '[0,0][500,200]',
      })
    );
    expect(result(xml).violations.some((x) => x.rule === 'pole-z-opisem')).toBe(false);
  });
});

describe('Ordering and summary', () => {
  it('errors come before warnings', () => {
    const xml = screen(
      node({ ...BUTTON, text: 'Ok', bounds: '[0,0][90,90]' }),
      node({ ...BUTTON, bounds: '[0,300][300,600]' })
    );
    const w = result(xml);
    expect(w.violations[0].severity).toBe('error');
    expect(w.elementsChecked).toBe(2);
    expect(w.withContrast).toBe(false);
  });

  it('without a screenshot skips contrast, not everything else', () => {
    const w = result(screen(node({ ...BUTTON, text: 'Zapłać' })));
    expect(w.violations.some((n) => n.rule === 'slaby-kontrast')).toBe(false);
    expect(RULES.some((r) => r.name === 'slaby-kontrast')).toBe(true);
  });
});

// ----------------------------- image and contrast -----------------------------

/** Minimal PNG: RGBA, no interlacing, filter 0 - exactly what `screencap -p` produces. */
function png(screenWidth: number, screenHeight: number, pixel: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc((screenWidth * 4 + 1) * screenHeight);
  let i = 0;
  for (let y = 0; y < screenHeight; y++) {
    raw[i++] = 0;
    for (let x = 0; x < screenWidth; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw[i++] = r; raw[i++] = g; raw[i++] = b; raw[i++] = a;
    }
  }
  const block = (kind: string, content: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(content.length);
    return Buffer.concat([length, Buffer.from(kind, 'latin1'), content, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(screenWidth, 0);
  ihdr.writeUInt32BE(screenHeight, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    block('IHDR', ihdr),
    block('IDAT', deflateSync(raw)),
    block('IEND', Buffer.alloc(0)),
  ]);
}

describe('Reading the screenshot', () => {
  it('reads PNG without adding dependencies', () => {
    const image = decodePng(png(2, 2, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255])));
    expect(image?.width).toBe(2);
    expect(Array.from(image!.pixels.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(image!.pixels.slice(4, 8))).toEqual([0, 0, 255, 255]);
  });

  it('refuses rather than guesses when it is not a PNG', () => {
    expect(decodePng(Buffer.from('to nie obraz'))).toBeNull();
  });
});

describe('Contrast', () => {
  it('computes the ratio per WCAG', () => {
    // Black on white is 21:1 - the boundary value that identifies the formula.
    expect(contrastRatio(luminance(255, 255, 255), luminance(0, 0, 0))).toBeCloseTo(21, 1);
  });

  it('takes the two dominant colors of the region', () => {
    const image = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [0, 0, 0, 255])))!;
    const contrastResult = contrastInRegion(image, { x1: 0, y1: 0, x2: 20, y2: 20 });
    expect(contrastResult!.ratio).toBeCloseTo(21, 0);
  });

  it('reports gray text on white, leaves black alone', () => {
    const gray = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [170, 170, 170, 255])))!;
    const black = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [0, 0, 0, 255])))!;
    const xml = screen(node({ ...BUTTON, text: 'Koszyk', bounds: '[0,0][20,20]' }));
    const nodes: UiNode[] = parseTree(xml);

    const withGray = audit({ nodes: nodes, density: DENSITY, image: gray }).violations;
    const withBlack = audit({ nodes: nodes, density: DENSITY, image: black }).violations;
    expect(withGray.filter((n) => n.rule === 'slaby-kontrast')).toHaveLength(1);
    expect(withBlack.filter((n) => n.rule === 'slaby-kontrast')).toHaveLength(0);
  });

  it('below 3:1 is an error, between 3 and 4.5 only a suspicion', () => {
    // The tree dump doesn't give the font size, and for large text the threshold
    // is 3:1 - so the middle of the range stays a question, not a verdict.
    const barely = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [140, 140, 140, 255])))!;
    const awful = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [220, 220, 220, 255])))!;
    const nodes = parseTree(screen(node({ ...BUTTON, text: 'Koszyk', bounds: '[0,0][20,20]' })));

    const a = audit({ nodes: nodes, density: DENSITY, image: barely }).violations.find((n) => n.rule === 'slaby-kontrast');
    const b = audit({ nodes: nodes, density: DENSITY, image: awful }).violations.find((n) => n.rule === 'slaby-kontrast');
    expect(a?.severity).toBe('suspected');
    expect(b?.severity).toBe('error');
  });
});

describe('Rule: icon contrast (1.4.11)', () => {
  const ICON = {
    ...BUTTON,
    class: 'android.widget.ImageView',
    'resource-id': 'com.example.shop:id/ikonaKoszyk',
    'content-desc': 'Koszyk',
    text: '',
    bounds: '[0,0][20,20]',
  };
  // Screen much larger than the icon, to avoid the "large graphic is usually a
  // photo/background" limit. Lower half of the icon's bounds in the given color,
  // the rest white.
  const iconImage = (iconColor: number[]) =>
    decodePng(png(40, 40, (x, y) => (x < 20 && y >= 10 && y < 20 ? iconColor : [255, 255, 255, 255])))!;

  it('reports low contrast of a meaningful icon', () => {
    const nodes = parseTree(screen(node(ICON)));
    const violations = audit({ nodes: nodes, density: DENSITY, image: iconImage([170, 170, 170, 255]) }).violations;
    const icon = violations.filter((n) => n.rule === 'slaby-kontrast-ikony');
    expect(icon).toHaveLength(1);
    expect(icon[0].criterion).toBe('WCAG 1.4.11');
    expect(icon[0].severity).toBe('warning');
  });

  it('leaves an icon with good contrast alone', () => {
    const nodes = parseTree(screen(node(ICON)));
    const violations = audit({ nodes: nodes, density: DENSITY, image: iconImage([0, 0, 0, 255]) }).violations;
    expect(violations.some((n) => n.rule === 'slaby-kontrast-ikony')).toBe(false);
  });

  it('skips decorative graphics - non-clickable and undescribed (1.4.11 does not apply)', () => {
    const decoration = { ...ICON, 'content-desc': '', clickable: 'false', 'long-clickable': 'false' };
    const nodes = parseTree(screen(node(decoration)));
    const violations = audit({ nodes: nodes, density: DENSITY, image: iconImage([170, 170, 170, 255]) }).violations;
    expect(violations.some((n) => n.rule === 'slaby-kontrast-ikony')).toBe(false);
  });
});


/**
 * Barriers that only show up at an enlarged font size.
 *
 * The same screen at 100% and 200% is the only check on this list that neither a
 * Play report nor CI tests will do - they measure a single run in the default
 * configuration.
 */
describe('Rule: truncated text', () => {
  it('recognizes an ellipsis at the end of the text', () => {
    const withEllipsis = screen(node({ ...BUTTON, clickable: 'false', text: 'Przelew na rachunek…' }));
    const withThreeDots = screen(node({ ...BUTTON, clickable: 'false', text: 'Przelew na rachunek...' }));
    expect(result(withEllipsis).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(1);
    expect(result(withThreeDots).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(1);
  });

  it('does not flag an ellipsis mid-sentence', () => {
    const xml = screen(node({ ...BUTTON, clickable: 'false', text: 'Poczekaj… już liczymy' }));
    expect(result(xml).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(0);
  });
});

describe('Rule: clickable without focus', () => {
  it('reports an element neither a keyboard nor a switch can reach', () => {
    const xml = screen(node({ ...BUTTON, text: 'Zapłać', focusable: 'false' }));
    const n = result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa');
    expect(n).toHaveLength(1);
    expect(n[0].criterion).toContain('2.1.1');
  });

  it('stays silent when focus can land on a descendant', () => {
    // A clickable list row is sometimes non-focusable, with focus held by its interior.
    const xml = screen(
      node(
        { ...BUTTON, focusable: 'false', bounds: '[0,0][500,300]' },
        node({ ...BUTTON, clickable: 'false', focusable: 'true', text: 'Zapłać' })
      )
    );
    expect(result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa')).toHaveLength(0);
  });

  it('also stays silent when an ancestor holds focus', () => {
    const xml = screen(
      node(
        { ...BUTTON, clickable: 'false', focusable: 'true', bounds: '[0,0][500,300]' },
        node({ ...BUTTON, focusable: 'false', text: 'Zapłać' })
      )
    );
    expect(result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa')).toHaveLength(0);
  });
});

describe('Diff of two runs', () => {
  const at100 = result(screen(node({ ...BUTTON, text: 'Zapłać rachunek', bounds: '[0,0][500,300]' })));
  const at200 = result(
    screen(
      node({ ...BUTTON, text: 'Zapłać rachu…', bounds: '[0,0][500,300]' }),
      node({ ...BUTTON, text: 'Ok', 'resource-id': 'com.example.shop:id/ok', bounds: '[0,400][90,490]' })
    )
  );

  it('returns only what was absent at the normal font size', () => {
    const freshItems = auditDiff(at100, at200);
    expect(freshItems.map((n) => n.rule).sort()).toEqual(['maly-cel', 'uciety-tekst']);
  });

  it('matches by rule and element, since bounds differ at another font size', () => {
    // The same missing label in both runs should drop out of the diff, even
    // though the element occupies a different spot on screen after enlargement.
    const a = result(screen(node({ ...BUTTON, bounds: '[0,0][300,300]' })));
    const b = result(screen(node({ ...BUTTON, bounds: '[0,0][460,460]' })));
    expect(auditDiff(a, b)).toEqual([]);
  });
});
