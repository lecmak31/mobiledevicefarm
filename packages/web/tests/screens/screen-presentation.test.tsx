import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/react';
import { deviceApi } from '../../src/lib/api.js';
import { renderScreen } from '../helpers/render.js';

vi.mock('../../src/lib/api.js', () => ({
  deviceApi: { presentation: vi.fn() },
}));

const {
  ScreenOverlay,
  SimulationWindow,
  frameRadius,
  reportColorChange,
  colorBlindnessMatrix,
  simulationMatrices,
  combinedMatrix,
  TransformBadge,
  shapeMatches,
  imageFilter,
  INVERSION_MATRIX,
  useScreenPresentation,
} = await import('../../src/components/device/ScreenPresentation.js');

/**
 * What the preview can't reproduce.
 *
 * Two things happen on the phone's panel after the image is captured: color
 * transforms (which can't be reproduced — a badge announces them) and the image
 * being covered by rounded corners and the camera cutout (which the mask
 * reproduces, since Android reports the exact shape).
 */

const PIXEL = {
  shape: {
    width: 1080,
    height: 2424,
    corners: { topLeft: 138, topRight: 138, bottomRight: 138, bottomLeft: 138 },
    cutout: {
      path: 'm 581.5,86 a 42,42 0 0 0 -84,0 42,42 0 0 0 84,0 z',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    },
  },
  transforms: [],
  colorBlindness: null,
} as const;

describe('Overlay: shape mask', () => {
  it('draws rounded corners and the cutout', () => {
    const { container } = renderScreen(
      <ScreenOverlay presentation={PIXEL} imageWidth={1080} imageHeight={2424} />
    );

    const paths = container.querySelectorAll('path');
    expect(paths).toHaveLength(2);
    // The first path is the screen rectangle minus a rounded rectangle — only what
    // the panel doesn't show gets painted over.
    expect(paths[0].getAttribute('fill-rule')).toBe('evenodd');
    expect(paths[0].getAttribute('d')).toContain('A 138,138');
    expect(paths[1].getAttribute('d')).toBe(PIXEL.shape.cutout.path);
  });

  it('does not intercept touches', () => {
    // The phone's touchscreen is still under the mask — a corner you can't see
    // still responds to touch and must receive it.
    const { container } = renderScreen(
      <ScreenOverlay presentation={PIXEL} imageWidth={1080} imageHeight={2424} />
    );
    // `className` on an SVG element is an object, not a string — hence reading the attribute.
    expect(container.querySelector('svg')?.getAttribute('class')).toContain(
      'pointer-events-none'
    );
  });

  it('stays silent when the phone is rotated relative to the shape description', () => {
    // The shape describes the screen in portrait, the stream arrived in landscape.
    // The mask would then draw the corners across the image — better to draw nothing.
    const { container } = renderScreen(
      <ScreenOverlay presentation={PIXEL} imageWidth={2424} imageHeight={1080} />
    );
    expect(container.querySelector('svg')).toBeNull();
  });

  it('stays silent when the phone has nothing to cover', () => {
    const flat = {
      shape: {
        width: 1080,
        height: 2400,
        corners: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
        cutout: null,
      },
      transforms: [],
    } as const;
    const { container } = renderScreen(
      <ScreenOverlay presentation={flat} imageWidth={1080} imageHeight={2400} />
    );
    expect(container.querySelector('svg')).toBeNull();
  });

  it('does not guess the shape without a reading from the phone', () => {
    const { container } = renderScreen(
      <ScreenOverlay presentation={null} imageWidth={1080} imageHeight={2424} />
    );
    expect(container.querySelector('svg')).toBeNull();
  });
});

describe('Shape matches the image', () => {
  it('accepts small aspect-ratio drift', () => {
    // The stream is sometimes rescaled, so the aspect ratio can differ at the third
    // decimal place — that is not a rotation.
    expect(shapeMatches({ width: 1080, height: 2424 }, 1079, 2424)).toBe(true);
  });

  it('rejects rotation', () => {
    expect(shapeMatches({ width: 1080, height: 2424 }, 2424, 1080)).toBe(false);
  });

  it('rejects missing image dimensions', () => {
    expect(shapeMatches({ width: 1080, height: 2424 }, 0, 0)).toBe(false);
  });
});

describe('Color-transform badge', () => {
  it('says what the preview does not show', () => {
    renderScreen(
      <TransformBadge presentation={{ ...PIXEL, transforms: ['inversion'] }} />
    );
    expect(screen.getByText(/color inversion/i)).toBeInTheDocument();
  });

  it('lists everything the phone applies at once', () => {
    renderScreen(
      <TransformBadge
        presentation={{ ...PIXEL, transforms: ['dimming', 'blueLight'] }}
      />
    );
    expect(screen.getByText(/extra dim, blue light filter/i)).toBeInTheDocument();
  });

  it('stays silent when the phone applies nothing', () => {
    renderScreen(<TransformBadge presentation={PIXEL} />);
    expect(screen.queryByText(/simulates|applies/i)).not.toBeInTheDocument();
  });

  it('keeps a fixed height so the preview does not resize', () => {
    // The badge appearing took 26 px from the preview area and the phone shrank the
    // moment inversion turned on. jsdom doesn't compute layout, so we check the
    // mechanism: the same bar at the same height in both states.
    const empty = renderScreen(<TransformBadge presentation={PIXEL} />);
    const emptyBar = empty.container.firstElementChild;
    expect(emptyBar?.className).toContain('h-6');

    const full = renderScreen(
      <TransformBadge presentation={{ ...PIXEL, transforms: ['inversion'] }} />
    );
    expect(full.container.firstElementChild?.className).toBe(emptyBar?.className);
  });
});

/**
 * Color inversion simulation.
 *
 * The only place in this module that doesn't mirror something but fakes it — so the
 * matrix must match the one Android applies, and the badge must say plainly that
 * it's a simulation.
 */
describe('Inversion simulation', () => {
  /** A matrix row: three color coefficients, the alpha coefficient, an offset. */
  const applyInversion = ([r, g, b]: number[]) =>
    INVERSION_MATRIX.slice(0, 3).map((w) => w[0] * r + w[1] * g + w[2] * b + w[4]);

  const approxEqual = (a: number[], b: number[]) =>
    a.every((v, i) => Math.abs(v - b[i]) < 0.005);

  it('turns white into black and black into white', () => {
    expect(approxEqual(applyInversion([1, 1, 1]), [0, 0, 0])).toBe(true);
    expect(approxEqual(applyInversion([0, 0, 0]), [1, 1, 1])).toBe(true);
  });

  it('leaves 50% gray in place', () => {
    // A check that the filter computes in the same space as Android.
    // In linear space the same matrix would give ~0.9 here instead of 0.5.
    expect(approxEqual(applyInversion([0.5, 0.5, 0.5]), [0.5, 0.5, 0.5])).toBe(true);
  });

  it('preserves hue rather than flipping it like `invert(1)`', () => {
    // Red should come out light red, not green — that's the difference between
    // Android's matrix and a plain `255 − value`.
    const [r, g, b] = applyInversion([1, 0, 0]);
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
    expect(Math.abs(g - b)).toBeLessThan(0.01);
  });

  it('applies the filter only when the phone has inversion on', () => {
    expect(imageFilter(null)).toBeUndefined();
    expect(imageFilter(PIXEL)).toBeUndefined();
    expect(imageFilter({ ...PIXEL, transforms: ['inversion'] })).toBe(
      'url(#mdf-symulacja-barw)'
    );
  });

  it('does not fake what it cannot reproduce', () => {
    // The preview doesn't reproduce dimming or the blue-light filter — it only
    // warns about them.
    expect(imageFilter({ ...PIXEL, transforms: ['dimming'] })).toBeUndefined();
  });

  it('exposes the filter definition computed in sRGB', () => {
    const { container } = renderScreen(
      <ScreenOverlay
        presentation={{ ...PIXEL, transforms: ['inversion'] }}
        imageWidth={1080}
        imageHeight={2424}
      />
    );
    const filter = container.querySelector('filter');
    expect(filter?.getAttribute('id')).toBe('mdf-symulacja-barw');
    // Without sRGB the filter would compute in linear space and drift from the phone.
    expect(filter?.getAttribute('color-interpolation-filters')).toBe('sRGB');
  });

  it('says it simulates, not that it shows', () => {
    renderScreen(
      <TransformBadge presentation={{ ...PIXEL, transforms: ['inversion'] }} />
    );
    expect(screen.getByText(/simulates: color inversion/i)).toBeInTheDocument();
    expect(screen.queryByText(/cannot show/i)).not.toBeInTheDocument();
  });

  it('separates what it simulates from what it only warns about', () => {
    renderScreen(
      <TransformBadge
        presentation={{ ...PIXEL, transforms: ['inversion', 'dimming'] }}
      />
    );
    expect(screen.getByText(/simulates: color inversion/i)).toBeInTheDocument();
    expect(screen.getByText(/applies: extra dim/i)).toBeInTheDocument();
  });
});

/**
 * Composing the chain into a single matrix.
 *
 * The WebGL shader takes one 4×5 matrix, not a list of `feColorMatrix`, so
 * `combinedMatrix` must give exactly the same result as applying the chain's
 * matrices one after another — otherwise the preview would drift from the phone.
 */
describe('Matrix composition for WebGL', () => {
  const applyMatrix = (m: number[][], [r, g, b]: number[]) =>
    m.slice(0, 3).map((w) => w[0] * r + w[1] * g + w[2] * b + w[4]);
  const approxEqual = (a: number[], b: number[]) =>
    a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

  it('no transform means no matrix', () => {
    expect(combinedMatrix(null)).toBeNull();
    expect(combinedMatrix(PIXEL)).toBeNull();
    expect(combinedMatrix({ ...PIXEL, transforms: ['dimming'] })).toBeNull();
  });

  it('a single inversion passes through unchanged', () => {
    const composed = combinedMatrix({ ...PIXEL, transforms: ['inversion'] })!;
    const inv = INVERSION_MATRIX.map((w) => [...w]);
    for (const color of [[1, 0, 0], [0.3, 0.6, 0.1], [1, 1, 1]]) {
      expect(approxEqual(applyMatrix(composed, color), applyMatrix(inv, color))).toBe(true);
    }
  });

  it('composes correction before inversion, just like the chain', () => {
    const pres = {
      ...PIXEL,
      transforms: ['inversion', 'colorBlindness'] as ('inversion' | 'colorBlindness')[],
      colorBlindness: { mode: 12, level: 0.7 },
    };
    const composed = combinedMatrix(pres)!;
    const [daltonizer, inv] = simulationMatrices(pres);
    for (const color of [[1, 0, 0], [0.2, 0.5, 0.9]]) {
      const expected = applyMatrix(inv, applyMatrix(daltonizer, color));
      expect(approxEqual(applyMatrix(composed, color), expected)).toBe(true);
    }
  });
});

/**
 * Color-correction simulation.
 *
 * Android has no ready matrix here — it computes one from a projection in LMS
 * space. We check the reimplemented algorithm with invariants that must hold no
 * matter how the numbers come out.
 */
describe('Color correction simulation', () => {
  const applyMatrix = (m: number[][], [r, g, b]: number[]) =>
    m.slice(0, 3).map((w) => w[0] * r + w[1] * g + w[2] * b + w[4]);

  const approxEqual = (a: number[], b: number[], tol = 0.01) =>
    a.every((v, i) => Math.abs(v - b[i]) < tol);

  it('leaves white and black alone', () => {
    // White lies in the plane the algorithm projects onto — by definition it can't
    // shift. If it did, the whole screen would change hue.
    for (const mode of [11, 12, 13]) {
      const m = colorBlindnessMatrix(mode, 0.7)!;
      expect(approxEqual(applyMatrix(m, [1, 1, 1]), [1, 1, 1])).toBe(true);
      expect(approxEqual(applyMatrix(m, [0, 0, 0]), [0, 0, 0])).toBe(true);
    }
  });

  it('deuteranomaly correction spreads the green error onto the other channels', () => {
    // That's what correction is: what the eye can't tell apart should appear where
    // it will be seen. So pure green must raise the red channel.
    const [r] = applyMatrix(colorBlindnessMatrix(12, 0.7)!, [0, 1, 0]);
    expect(r).toBeGreaterThan(0.05);
  });

  it('simulating the deficiency alone is a projection, so repeating it changes nothing', () => {
    // Values below ten are simulation, not correction: the image should look as a
    // person with the deficiency sees it. It's a projection onto a plane, so applied
    // a second time it must give the same — otherwise it wouldn't be one.
    const m = colorBlindnessMatrix(2, 0.7)!;
    const once = applyMatrix(m, [0, 1, 0]);
    expect(approxEqual(applyMatrix(m, once), once)).toBe(true);
  });

  it('correction does something different from simulating the same deficiency', () => {
    const simulation = applyMatrix(colorBlindnessMatrix(2, 0.7)!, [0, 1, 0]);
    const correction = applyMatrix(colorBlindnessMatrix(12, 0.7)!, [0, 1, 0]);
    expect(approxEqual(simulation, correction)).toBe(false);
  });

  it('saturation controls correction strength', () => {
    const weak = applyMatrix(colorBlindnessMatrix(12, 0.2)!, [0, 1, 0])[0];
    const strong = applyMatrix(colorBlindnessMatrix(12, 1)!, [0, 1, 0])[0];
    expect(strong).toBeGreaterThan(weak);
  });

  it('does not know modes beyond the three deficiencies', () => {
    // Zero is monochromacy, which Android does with a separate luminance matrix, not
    // the Daltonizer — faking anything here would be guessing.
    expect(colorBlindnessMatrix(0, 0.7)).toBeNull();
    expect(colorBlindnessMatrix(-1, 0.7)).toBeNull();
    expect(colorBlindnessMatrix(15, 0.7)).toBeNull();
  });

  it('applies correction before inversion, just like the phone', () => {
    // SurfaceFlinger composes `clientColorMatrix * saturation * daltonizer`, so
    // correction reaches the pixel first. An SVG filter feeds one step's output
    // into the next, so the order in the array is the order of application.
    const chain = simulationMatrices({
      ...PIXEL,
      transforms: ['inversion', 'colorBlindness'],
      colorBlindness: { mode: 12, level: 0.7 },
    });
    expect(chain).toHaveLength(2);
    expect(chain[0]).toEqual(colorBlindnessMatrix(12, 0.7));
    expect(chain[1][0][0]).toBe(0.402); // first row of the inversion matrix
  });

  it("applies grayscale with Android's luminance matrix", () => {
    const chain = simulationMatrices({ ...PIXEL, transforms: ['grayscale'] });
    expect(chain).toHaveLength(1);
    expect(applyMatrix(chain[0], [1, 0, 0])).toEqual([0.2126, 0.2126, 0.2126]);
  });

  it('says it simulates color correction', () => {
    renderScreen(
      <TransformBadge
        presentation={{
          ...PIXEL,
          transforms: ['colorBlindness'],
          colorBlindness: { mode: 12, level: 0.7 },
        }}
      />
    );
    expect(screen.getByText(/simulates: color correction/i)).toBeInTheDocument();
  });
});

/**
 * Shape of the preview frame.
 *
 * The mask alone painted the corners black inside a frame rounded its own way, so
 * instead of a rounded screen you saw four black wedges — a foreign element not on
 * the phone. The frame must take on the phone's radius so the mask hides under its
 * edge.
 */
describe('Preview frame rounding', () => {
  it("converts the phone's radius to the frame width", () => {
    // 138 px on a 1080 px screen is 12.8% of the width; a 400 px frame → 51 px.
    expect(frameRadius(PIXEL, 400, 1080, 2424)).toBe('51px 51px 51px 51px');
  });

  it("adds the border so the inner clip has the mask's radius", () => {
    // The mask measures from the width inside the border: 138 · (392/1080) = 50 px.
    // Outer radius 50 + 4 = 54 px, so the inner clip 54 − 4 = 50 px coincides with
    // the mask and the dark arc in the corner disappears.
    expect(frameRadius(PIXEL, 400, 1080, 2424, 4)).toBe('54px 54px 54px 54px');
  });

  it('stays silent when the phone is rotated relative to the shape description', () => {
    expect(frameRadius(PIXEL, 400, 2424, 1080)).toBeUndefined();
  });

  it('stays silent without a reading from the phone and without a known frame width', () => {
    expect(frameRadius(null, 400, 1080, 2424)).toBeUndefined();
    expect(frameRadius(PIXEL, undefined, 1080, 2424)).toBeUndefined();
  });

  it('does not round a phone without rounded corners', () => {
    const flat = {
      ...PIXEL,
      shape: { ...PIXEL.shape, corners: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 } },
    };
    expect(frameRadius(flat, 400, 1080, 2424)).toBeUndefined();
  });
});

/**
 * Explanation after turning on a simulation.
 *
 * The badge says "it's a simulation" in three words. Someone who just turned on
 * inversion and sees it in the preview may well think they're looking at the phone
 * — the dialog is the only place that says where this image comes from.
 */
describe('Explanation window', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('appears after enabling a simulation and says what it is about', async () => {
    renderScreen(<SimulationWindow user="u1" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    reportColorChange('inversion');

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText(/will simulate color inversion/i)).toBeInTheDocument();
    expect(screen.getByText(/does not contain it at all/i)).toBeInTheDocument();
    expect(screen.getByText(/short delay/i)).toBeInTheDocument();
    expect(screen.getByText(/screenshots and recordings/i)).toBeInTheDocument();
  });

  it('does not appear when disabling', () => {
    renderScreen(<SimulationWindow user="u1" />);
    reportColorChange(null);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes with a button and returns on the next enable', async () => {
    renderScreen(<SimulationWindow user="u1" />);
    reportColorChange('colorBlindness');
    await userEvent.click(await screen.findByRole('button', { name: /got it/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    reportColorChange('colorBlindness');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('remembers "Do not show again" per account, not per browser', async () => {
    const { unmount } = renderScreen(<SimulationWindow user="u1" />);
    reportColorChange('inversion');
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: /got it/i }));

    reportColorChange('inversion');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();

    // A different account in the same browser should see the explanation for the first time.
    renderScreen(<SimulationWindow user="u2" />);
    reportColorChange('inversion');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});


/**
 * Ordering of color-state responses.
 *
 * The preview asks for two reasons at once: every ten seconds and right after a
 * settings toggle. The network doesn't promise responses return in request order —
 * and a read sent just before the toggle describes the state before it. When it
 * came back later, it reverted the preview and the simulation went dark right after
 * turning on.
 */
describe('Presentation read', () => {
  function Probe() {
    const presentation = useScreenPresentation('S1');
    return <span data-testid="stan">{presentation ? presentation.transforms.join(',') || 'brak' : 'nic'}</span>;
  }

  it('does not let an older response undo a newer one', async () => {
    const pending: Array<(v: unknown) => void> = [];
    vi.mocked(deviceApi.presentation).mockImplementation(
      () => new Promise((res) => { pending.push(res); })
    );

    renderScreen(<Probe />);
    await waitFor(() => expect(pending).toHaveLength(1));

    // Toggling inversion sends a second request before the first returned.
    reportColorChange('inversion');
    await waitFor(() => expect(pending).toHaveLength(2));

    pending[1]({ ...PIXEL, transforms: ['inversion'] });
    await waitFor(() => expect(screen.getByTestId('stan')).toHaveTextContent('inversion'));

    // A late response from before the toggle must not change anything.
    pending[0]({ ...PIXEL, transforms: [] });
    await new Promise((res) => setTimeout(res, 10));
    expect(screen.getByTestId('stan')).toHaveTextContent('inversion');
  });
});
