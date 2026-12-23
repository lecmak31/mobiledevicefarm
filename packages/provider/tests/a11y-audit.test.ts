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
 * mechanically — and only those.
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

describe('Zrzut drzewa widoku', () => {
  it('zachowuje rodzica, żeby wiedzieć, co jest pod elementem', () => {
    const nodes = parseTree(
      screen(
        node({ ...BUTTON, bounds: '[0,0][100,100]' }, node({ ...BUTTON, text: 'Zapłać' }))
      )
    );
    expect(nodes).toHaveLength(2);
    expect(nodes[0].parent).toBe(-1);
    expect(nodes[1].parent).toBe(0);
  });

  it('odkodowuje encje w tekście', () => {
    const nodes = parseTree(screen(node({ ...BUTTON, text: 'Kowalski &amp; syn &quot;A&quot;' })));
    expect(nodes[0].text).toBe('Kowalski & syn "A"');
  });

  it('czyta obrys jako liczby', () => {
    const nodes = parseTree(screen(node(BUTTON)));
    expect(nodes[0].rect).toEqual({ x1: 100, y1: 200, x2: 400, y2: 400 });
  });
});

describe('Reguła: brak etykiety', () => {
  it('zgłasza klikalny element, pod którym nie ma nic do przeczytania', () => {
    const n = result(screen(node(BUTTON))).violations.filter((x) => x.rule === 'brak-etykiety');
    expect(n).toHaveLength(1);
    expect(n[0].severity).toBe('error');
    expect(n[0].criterion).toContain('1.1.1');
  });

  it('milczy, gdy tekst niesie dziecko', () => {
    // A clickable container is sometimes empty, and that's fine — the reader announces the child.
    const xml = screen(
      node({ ...BUTTON, bounds: '[0,0][300,300]' }, node({ ...BUTTON, clickable: 'false', text: 'Zapłać' }))
    );
    expect(result(xml).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });

  it('przyjmuje sam opis dla czytnika, bez widocznego tekstu', () => {
    const xml = screen(node({ ...BUTTON, 'content-desc': 'Zapłać rachunek' }));
    expect(result(xml).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });

  it('nie zgłasza elementów niewidocznych i wyłączonych', () => {
    const zeroSize = screen(node({ ...BUTTON, bounds: '[0,0][0,0]' }));
    const disabledNode = screen(node({ ...BUTTON, enabled: 'false' }));
    expect(result(zeroSize).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
    expect(result(disabledNode).violations.filter((x) => x.rule === 'brak-etykiety')).toHaveLength(0);
  });
});

describe('Reguła: rozmiar celu dotykowego', () => {
  it('mierzy w dp, nie w pikselach', () => {
    // 134 px at 450 dpi is 47.6 dp — a hair too little.
    const tooSmall = screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][134,134]' }));
    const enough = screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][135,135]' }));
    expect(result(tooSmall).violations.filter((x) => x.rule === 'maly-cel')).toHaveLength(1);
    expect(result(enough).violations.filter((x) => x.rule === 'maly-cel')).toHaveLength(0);
  });

  it('podaje wymiar w opisie, żeby było wiadomo o ile za mało', () => {
    const n = result(screen(node({ ...BUTTON, text: 'Ok', bounds: '[0,0][90,135]' }))).violations.find(
      (x) => x.rule === 'maly-cel'
    );
    expect(n?.description).toContain('32×48 dp');
    expect(n?.description).toContain(`${MIN_TARGET_DP}`);
  });
});

describe('Pozostałe reguły z drzewa', () => {
  it('wskazuje dwa klikalne elementy o tej samej nazwie', () => {
    const xml = screen(
      node({ ...BUTTON, text: 'Więcej', bounds: '[0,0][200,200]' }),
      node({ ...BUTTON, text: 'Więcej', bounds: '[0,300][200,500]' })
    );
    const n = result(xml).violations.filter((x) => x.rule === 'duplikat-etykiety');
    expect(n).toHaveLength(2);
    expect(n[0].description).toContain('więcej');
  });

  it('wytyka etykietę powtarzającą rodzaj elementu', () => {
    const xml = screen(node({ ...BUTTON, 'content-desc': 'przycisk zapłać', bounds: '[0,0][200,200]' }));
    expect(result(xml).violations.filter((x) => x.rule === 'etykieta-smieciowa')).toHaveLength(1);
  });

  it('nie czepia się nazwy, w której słowo jest częścią innego wyrazu', () => {
    // "Iconography" is not "icon" — we split into words rather than matching a substring.
    const xml = screen(node({ ...BUTTON, 'content-desc': 'Ikonografia', bounds: '[0,0][200,200]' }));
    expect(result(xml).violations.filter((x) => x.rule === 'etykieta-smieciowa')).toHaveLength(0);
  });

  it('zgłasza pole do wpisywania bez opisu i podpowiedzi', () => {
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

  it('zgłasza pole edytowalne z contentDescription — TalkBack go nie przeczyta', () => {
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
    // Since the field HAS a description, "field without a label" stays silent — the rules don't overlap.
    expect(result(xml).violations.some((x) => x.rule === 'pole-bez-etykiety')).toBe(false);
  });

  it('nie czepia się pola opisanego podpowiedzią (hint), a nie contentDescription', () => {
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

describe('Kolejność i podsumowanie', () => {
  it('błędy idą przed ostrzeżeniami', () => {
    const xml = screen(
      node({ ...BUTTON, text: 'Ok', bounds: '[0,0][90,90]' }),
      node({ ...BUTTON, bounds: '[0,300][300,600]' })
    );
    const w = result(xml);
    expect(w.violations[0].severity).toBe('error');
    expect(w.elementsChecked).toBe(2);
    expect(w.withContrast).toBe(false);
  });

  it('bez zrzutu ekranu pomija kontrast, a nie całą resztę', () => {
    const w = result(screen(node({ ...BUTTON, text: 'Zapłać' })));
    expect(w.violations.some((n) => n.rule === 'slaby-kontrast')).toBe(false);
    expect(RULES.some((r) => r.name === 'slaby-kontrast')).toBe(true);
  });
});

// ————————————————————————————— image and contrast —————————————————————————————

/** Minimal PNG: RGBA, no interlacing, filter 0 — exactly what `screencap -p` produces. */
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

describe('Odczyt zrzutu ekranu', () => {
  it('czyta PNG bez dokładania zależności', () => {
    const image = decodePng(png(2, 2, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255])));
    expect(image?.width).toBe(2);
    expect(Array.from(image!.pixels.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(image!.pixels.slice(4, 8))).toEqual([0, 0, 255, 255]);
  });

  it('odmawia zamiast zgadywać, gdy to nie jest PNG', () => {
    expect(decodePng(Buffer.from('to nie obraz'))).toBeNull();
  });
});

describe('Kontrast', () => {
  it('liczy stosunek zgodnie z WCAG', () => {
    // Black on white is 21:1 — the boundary value that identifies the formula.
    expect(contrastRatio(luminance(255, 255, 255), luminance(0, 0, 0))).toBeCloseTo(21, 1);
  });

  it('bierze dwie dominujące barwy obszaru', () => {
    const image = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [0, 0, 0, 255])))!;
    const contrastResult = contrastInRegion(image, { x1: 0, y1: 0, x2: 20, y2: 20 });
    expect(contrastResult!.ratio).toBeCloseTo(21, 0);
  });

  it('zgłasza szary tekst na białym tle, a czarnego nie rusza', () => {
    const gray = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [170, 170, 170, 255])))!;
    const black = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [0, 0, 0, 255])))!;
    const xml = screen(node({ ...BUTTON, text: 'Koszyk', bounds: '[0,0][20,20]' }));
    const nodes: UiNode[] = parseTree(xml);

    const withGray = audit({ nodes: nodes, density: DENSITY, image: gray }).violations;
    const withBlack = audit({ nodes: nodes, density: DENSITY, image: black }).violations;
    expect(withGray.filter((n) => n.rule === 'slaby-kontrast')).toHaveLength(1);
    expect(withBlack.filter((n) => n.rule === 'slaby-kontrast')).toHaveLength(0);
  });

  it('poniżej 3:1 to błąd, między 3 a 4,5 tylko podejrzenie', () => {
    // The tree dump doesn't give the font size, and for large text the threshold
    // is 3:1 — so the middle of the range stays a question, not a verdict.
    const barely = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [140, 140, 140, 255])))!;
    const awful = decodePng(png(20, 20, (_x, y) => (y < 15 ? [255, 255, 255, 255] : [220, 220, 220, 255])))!;
    const nodes = parseTree(screen(node({ ...BUTTON, text: 'Koszyk', bounds: '[0,0][20,20]' })));

    const a = audit({ nodes: nodes, density: DENSITY, image: barely }).violations.find((n) => n.rule === 'slaby-kontrast');
    const b = audit({ nodes: nodes, density: DENSITY, image: awful }).violations.find((n) => n.rule === 'slaby-kontrast');
    expect(a?.severity).toBe('suspected');
    expect(b?.severity).toBe('error');
  });
});

describe('Reguła: kontrast ikon (1.4.11)', () => {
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

  it('zgłasza słaby kontrast znaczącej ikony', () => {
    const nodes = parseTree(screen(node(ICON)));
    const violations = audit({ nodes: nodes, density: DENSITY, image: iconImage([170, 170, 170, 255]) }).violations;
    const icon = violations.filter((n) => n.rule === 'slaby-kontrast-ikony');
    expect(icon).toHaveLength(1);
    expect(icon[0].criterion).toBe('WCAG 1.4.11');
    expect(icon[0].severity).toBe('warning');
  });

  it('nie rusza ikony o dobrym kontraście', () => {
    const nodes = parseTree(screen(node(ICON)));
    const violations = audit({ nodes: nodes, density: DENSITY, image: iconImage([0, 0, 0, 255]) }).violations;
    expect(violations.some((n) => n.rule === 'slaby-kontrast-ikony')).toBe(false);
  });

  it('pomija grafikę dekoracyjną — nieklikalną i bez opisu (1.4.11 jej nie dotyczy)', () => {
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
 * Play report nor CI tests will do — they measure a single run in the default
 * configuration.
 */
describe('Reguła: ucięty tekst', () => {
  it('rozpoznaje wielokropek na końcu napisu', () => {
    const withEllipsis = screen(node({ ...BUTTON, clickable: 'false', text: 'Przelew na rachunek…' }));
    const withThreeDots = screen(node({ ...BUTTON, clickable: 'false', text: 'Przelew na rachunek...' }));
    expect(result(withEllipsis).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(1);
    expect(result(withThreeDots).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(1);
  });

  it('nie czepia się wielokropka w środku zdania', () => {
    const xml = screen(node({ ...BUTTON, clickable: 'false', text: 'Poczekaj… już liczymy' }));
    expect(result(xml).violations.filter((x) => x.rule === 'uciety-tekst')).toHaveLength(0);
  });
});

describe('Reguła: klikalny bez fokusa', () => {
  it('zgłasza element, do którego nie dojdzie ani klawiatura, ani przełącznik', () => {
    const xml = screen(node({ ...BUTTON, text: 'Zapłać', focusable: 'false' }));
    const n = result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa');
    expect(n).toHaveLength(1);
    expect(n[0].criterion).toContain('2.1.1');
  });

  it('milczy, gdy fokus ma gdzie usiąść pod spodem', () => {
    // A clickable list row is sometimes non-focusable, with focus held by its interior.
    const xml = screen(
      node(
        { ...BUTTON, focusable: 'false', bounds: '[0,0][500,300]' },
        node({ ...BUTTON, clickable: 'false', focusable: 'true', text: 'Zapłać' })
      )
    );
    expect(result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa')).toHaveLength(0);
  });

  it('milczy też, gdy fokus trzyma przodek', () => {
    const xml = screen(
      node(
        { ...BUTTON, clickable: 'false', focusable: 'true', bounds: '[0,0][500,300]' },
        node({ ...BUTTON, focusable: 'false', text: 'Zapłać' })
      )
    );
    expect(result(xml).violations.filter((x) => x.rule === 'klikalny-bez-fokusa')).toHaveLength(0);
  });
});

describe('Różnica dwóch przebiegów', () => {
  const at100 = result(screen(node({ ...BUTTON, text: 'Zapłać rachunek', bounds: '[0,0][500,300]' })));
  const at200 = result(
    screen(
      node({ ...BUTTON, text: 'Zapłać rachu…', bounds: '[0,0][500,300]' }),
      node({ ...BUTTON, text: 'Ok', 'resource-id': 'com.example.shop:id/ok', bounds: '[0,400][90,490]' })
    )
  );

  it('zwraca tylko to, czego przy zwykłej czcionce nie było', () => {
    const freshItems = auditDiff(at100, at200);
    expect(freshItems.map((n) => n.rule).sort()).toEqual(['maly-cel', 'uciety-tekst']);
  });

  it('dopasowuje po regule i elemencie, bo obrysy przy innej czcionce są inne', () => {
    // The same missing label in both runs should drop out of the diff, even
    // though the element occupies a different spot on screen after enlargement.
    const a = result(screen(node({ ...BUTTON, bounds: '[0,0][300,300]' })));
    const b = result(screen(node({ ...BUTTON, bounds: '[0,0][460,460]' })));
    expect(auditDiff(a, b)).toEqual([]);
  });
});
