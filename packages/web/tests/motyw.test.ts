import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Dark-theme compliance.
 *
 * Hardcoded colors only look wrong once dark mode is on — i.e. when nobody is
 * looking at them while writing the code. The device screen had thirteen spots
 * with `bg-white` and seven with the brand navy; in dark mode the tab panel glowed
 * white and the active tab was navy on navy.
 *
 * This test reads the sources, because jsdom doesn't compute Tailwind classes —
 * checking via render would show only class names, not their effect.
 */

const SRC_DIR = path.resolve(__dirname, '../src');

/**
 * Spots where white is intentional: they sit on a colored background (a toggle
 * knob, a dot on a red button), not on the theme surface.
 */
const ALLOWED = [/w-4 h-4 bg-white rounded-full/, /w-2 h-2 bg-white rounded-full/];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(fullPath);
    return entry.name.endsWith('.tsx') ? [fullPath] : [];
  });
}

/**
 * Light Tailwind palette shades as state backgrounds.
 *
 * `bg-amber-50` and friends are fixed — on a dark background they glow like a
 * flashlight. The dashboard's "Needs attention" bar was cream on navy. States use
 * the `warn`/`danger`/`ok`/`info`/`accent` tokens, which have separate values for
 * both themes.
 */
const FORBIDDEN_BG = /\b(bg|border)-(amber|yellow|red|green|blue|purple)-(50|100|200|300)\b/;

describe('Screens stick to theme tokens', () => {
  it('does not use light palette shades as state backgrounds', () => {
    const offenders: string[] = [];

    for (const file of files(SRC_DIR)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const match = line.match(FORBIDDEN_BG);
          if (match) {
            offenders.push(`${path.relative(SRC_DIR, file)}:${i + 1} (${match[0]})`);
          }
        });
    }

    expect(
      offenders,
      `użyj tokenów stanów (bg-warn-surface, bg-danger-surface…): ${offenders.join(', ')}`
    ).toEqual([]);
  });

  const allFiles = files(SRC_DIR);

  it('does not leave a background hardcoded to white', () => {
    const offenders: string[] = [];

    for (const file of allFiles) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (!line.includes('bg-white')) return;
          if (ALLOWED.some((pattern) => pattern.test(line))) return;
          offenders.push(`${path.relative(SRC_DIR, file)}:${i + 1}`);
        });
    }

    expect(offenders, `zamiast bg-white użyj bg-surface: ${offenders.join(', ')}`).toEqual([]);
  });

  it('does not use the brand navy as a text color', () => {
    // `brand-navy` is a fixed brand color, not a theme token — it disappears on a
    // dark background. Content uses `text-content`; emphasis comes from weight and accent.
    const offenders: string[] = [];

    for (const file of allFiles) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.includes('text-brand-navy')) {
            offenders.push(`${path.relative(SRC_DIR, file)}:${i + 1}`);
          }
        });
    }

    expect(offenders, `zamiast text-brand-navy użyj text-content: ${offenders.join(', ')}`).toEqual([]);
  });
});
