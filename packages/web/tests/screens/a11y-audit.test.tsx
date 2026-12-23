import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const api = { a11yAudit: vi.fn(), a11yAuditScale: vi.fn() };
vi.mock('../../src/lib/api.js', () => ({ deviceApi: api, getToken: () => 'token' }));

const { default: AccessibilityAudit } = await import(
  '../../src/components/device/AccessibilityAudit.js'
);

/**
 * The audit tab.
 *
 * A bare list of violations forces the user to hunt for the element by coordinates.
 * A box on the screenshot answers the one question a tester has after reading an
 * entry: where is it. So the test guards not that the results "show up", but that
 * they can be pointed to on the image.
 */
const RESULT = {
  elementsChecked: 94,
  withContrast: true,
  screenshot: 'aGVq',
  imageWidth: 1080,
  imageHeight: 2340,
  violations: [
    {
      rule: 'brak-etykiety',
      severity: 'error' as const,
      criterion: 'WCAG 1.1.1, 4.1.2',
      description: 'Element da się kliknąć, ale czytnik nie ma czego przeczytać.',
      element: 'Button (evoucherDots)',
      rect: { x1: 725, y1: 300, x2: 899, y2: 473 },
    },
    {
      rule: 'maly-cel',
      severity: 'warning' as const,
      criterion: 'WCAG 2.5.8',
      description: 'Cel dotykowy 40×40 dp, poniżej zalecanych 48×48 dp.',
      element: 'ImageButton (balanceIcon)',
      rect: { x1: 759, y1: 567, x2: 871, y2: 679 },
    },
  ],
};

describe('Accessibility audit tab', () => {
  beforeEach(() => {
    api.a11yAudit.mockReset();
    api.a11yAuditScale.mockReset();
    api.a11yAudit.mockResolvedValue(RESULT);
  });

  async function checkScreen() {
    renderScreen(<AccessibilityAudit serial="SERIAL1" />);
    await userEvent.click(screen.getByRole('button', { name: /check current screen|sprawdź bieżący ekran/i }));
    await waitFor(() => expect(api.a11yAudit).toHaveBeenCalledWith('SERIAL1'));
  }

  it('lists what the check covers (without running it)', () => {
    renderScreen(<AccessibilityAudit serial="SERIAL1" />);
    expect(
      screen.getByText(/what this check covers|co wchodzi w skład badania/i)
    ).toBeInTheDocument();
    // Representative items — including new rules from this session.
    expect(screen.getByText(/1\.4\.11/)).toBeInTheDocument();
    expect(screen.getByText(/contentDescription/i)).toBeInTheDocument();
  });

  it("draws an outline of each violation in the screenshot's coordinates", async () => {
    await checkScreen();

    // `viewBox` in the phone's resolution: scaling the image to the panel width
    // must not require recomputing the outlines by hand.
    const svg = document.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 1080 2340');

    const outlines = svg.querySelectorAll('rect');
    expect(outlines).toHaveLength(2);
    expect(outlines[0].getAttribute('x')).toBe('725');
    expect(outlines[0].getAttribute('width')).toBe('174');
  });

  it('pointing at a violation in the list highlights it on the screenshot', async () => {
    await checkScreen();
    const outline = () => document.querySelectorAll('svg rect')[1];
    expect(outline().getAttribute('fill')).toBe('none');

    await userEvent.click(screen.getByText('ImageButton (balanceIcon)'));
    expect(outline().getAttribute('fill')).not.toBe('none');
    expect(outline().getAttribute('stroke-width')).toBe('10');
  });

  it('clicking an outline works the other way round', async () => {
    await checkScreen();
    const outlines = document.querySelectorAll('svg rect');
    await userEvent.click(outlines[0]);
    expect(outlines[0].getAttribute('stroke-width')).toBe('10');
    expect(outlines[1].getAttribute('stroke-width')).toBe('4');
  });

  /**
   * The engine (shared, runs on the provider) writes its sentences in Polish; the
   * EN UI showed them untranslated. With `params` the UI builds the sentence itself.
   */
  it("the violation description is in the UI language, not the engine's language", async () => {
    api.a11yAudit.mockResolvedValue({
      ...RESULT,
      violations: [
        {
          rule: 'slaby-kontrast',
          severity: 'error' as const,
          criterion: 'WCAG 1.4.3',
          description: 'Kontrast tekstu około 2.9:1 przy wymaganych 4,5:1.',
          params: { ratio: 2.9 },
          element: 'TextView',
          rect: { x1: 0, y1: 0, x2: 100, y2: 40 },
        },
        RESULT.violations[1],
      ],
    });
    await checkScreen();

    expect(screen.getByText(/Text contrast about 2\.9:1 where 4\.5:1 is required/)).toBeInTheDocument();
    expect(screen.queryByText(/Kontrast tekstu/)).not.toBeInTheDocument();
    // An older provider sends no params — its sentence is still shown as is.
    expect(screen.getByText('Cel dotykowy 40×40 dp, poniżej zalecanych 48×48 dp.')).toBeInTheDocument();
  });

  it('says how many were checked, so the violation count means something', async () => {
    await checkScreen();
    expect(screen.getByText(/94/)).toBeInTheDocument();
  });

  it('an empty result is information, not silence', async () => {
    api.a11yAudit.mockResolvedValue({ ...RESULT, violations: [] });
    await checkScreen();
    expect(screen.getByText(/nothing found|nic nie znaleziono/i)).toBeInTheDocument();
  });

  it('zero elements means "could not read", not "clean"', async () => {
    // A protected screen (FLAG_SECURE) or an app without a tree gives zero nodes.
    // "Nothing found" would be false — the audit had nothing to check.
    api.a11yAudit.mockResolvedValue({ ...RESULT, violations: [], elementsChecked: 0 });
    await checkScreen();
    expect(
      screen.getByText(/could not read this screen|nie udało się odczytać/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/nothing found|nic nie znaleziono/i)).not.toBeInTheDocument();
  });

  it('shows which foreground app the audit targeted', async () => {
    api.a11yAudit.mockResolvedValue({ ...RESULT, pkg: 'com.example.shop' });
    await checkScreen();
    expect(screen.getByText(/com\.example\.shop/)).toBeInTheDocument();
  });

  it('a failed check reports itself instead of leaving the old result', async () => {
    api.a11yAudit.mockRejectedValue(new Error('brak łączności'));
    await checkScreen();
    expect(screen.getByText(/could not be checked|nie udało się sprawdzić/i)).toBeInTheDocument();
  });

  it('without a screenshot shows the list alone instead of refusing everything', async () => {
    // The screenshot can fail on a busy phone — the view-tree results are still
    // valid then and worth showing.
    api.a11yAudit.mockResolvedValue({ ...RESULT, screenshot: null, withContrast: false });
    await checkScreen();
    expect(document.querySelector('svg')).toBeNull();
    expect(screen.getByText('Button (evoucherDots)')).toBeInTheDocument();
  });

  /**
   * Comparison at 200% font size.
   *
   * We show the difference, not the whole: violations present at the normal size
   * too were seen by the tester in the first pass, and mixing both lists would make
   * them guess what the larger font actually broke.
   */
  it('after a check at 200% shows only the new violations', async () => {
    api.a11yAuditScale.mockResolvedValue({
      scaleBefore: 1,
      scaleAfter: 2,
      before: { violations: RESULT.violations, elementsChecked: 94, withContrast: true },
      after: { violations: RESULT.violations, elementsChecked: 96, withContrast: true },
      new: [
        {
          rule: 'uciety-tekst',
          severity: 'warning' as const,
          criterion: 'WCAG 1.4.4, 1.4.10',
          description: 'Napis „Przelew na rachu…" nie zmieścił się i został ucięty.',
          element: 'TextView (title)',
          rect: { x1: 40, y1: 900, x2: 700, y2: 980 },
        },
      ],
      screenshot: 'aGVq',
      imageWidth: 1080,
      imageHeight: 2340,
    });

    renderScreen(<AccessibilityAudit serial="SERIAL1" />);
    await userEvent.click(screen.getByRole('button', { name: /200%/ }));
    await waitFor(() => expect(api.a11yAuditScale).toHaveBeenCalledWith('SERIAL1'));

    expect(await screen.findByText('TextView (title)')).toBeInTheDocument();
    expect(screen.queryByText('Button (evoucherDots)')).not.toBeInTheDocument();
    // How many there were at the normal size, so "1 new" has a baseline to compare against.
    expect(
      screen.getByText(/there were 2 at normal size|przy zwykłej było 2/i)
    ).toBeInTheDocument();
    expect(document.querySelectorAll('svg rect')).toHaveLength(1);
  });
});
