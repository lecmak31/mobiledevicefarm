/* eslint-disable react-refresh/only-export-components --
   This module is meant to be one file: the hook and the shape-matching logic live
   next to the components so the whole thing can be disabled and removed in one
   place. The price is a full page reload instead of hot refresh when editing this
   file. */
import { useEffect, useState } from 'react';
import { deviceApi, type Presentation } from '../../lib/api.js';
import { useT } from '../../lib/i18n/index.js';
import type { TranslationKey } from '../../lib/i18n/index.js';

/**
 * What the preview doesn't show — and what can be done about it.
 *
 * The image in the browser is a stack of layers composited by SurfaceFlinger. The
 * phone's panel then does two more things to it that aren't in that image:
 *
 * 1. It applies a color matrix — inversion, grayscale, color-blindness correction,
 *    dimming, blue-light filter. Measured on three phones from three makers: with
 *    inversion on, the preview and a `screencap` have pixels identical to inversion
 *    off, to the unit. This can't be reproduced from the capture, so the preview
 *    says so outright instead of pretending it shows everything.
 * 2. It physically masks the image — with rounded corners and the camera cutout.
 *    The capture is a full rectangle: the extreme `(0,0)` pixel carries the app's
 *    color, though a human never sees it. This one we can honor, because Android
 *    reports the exact screen shape.
 *
 * All of this lives in this one file and in `provider/android/screen-presentation.ts`.
 * To disable it, just flip the constant below — the phone polling disappears too,
 * not only the drawing.
 */
export const SCREEN_PRESENTATION_ENABLED = true;

/**
 * Color-transform simulation in the preview.
 *
 * Separate from the main switch because it's the only place in this module that
 * doesn't REPRODUCE something but fakes it: the rest shows either the truth from the
 * phone (the mask) or says it's missing (the badge). If the simulation ever started
 * to mislead, it's turned off here without touching the others.
 */
export const COLOR_SIM_ENABLED = true;

const FILTER_ID = 'mdf-symulacja-barw';

/**
 * Inversion matrix — the same one Android applies.
 *
 * Straight from `MATRIX_INVERT_COLOR` in `ColorDisplayService`. Stored there by
 * columns, laid out here as `feColorMatrix` rows: four rows of five numbers, the
 * last column being the offset.
 *
 * This is NOT `255 − value`. White goes to black and vice versa, but the hue stays:
 * pure red comes out as a light salmon, not green, and 50% gray stays put. A plain
 * inversion would give an image clearly different from what's on the phone — which
 * is exactly why we take Android's matrix instead of reaching for `filter: invert(1)`.
 */
export const INVERSION_MATRIX: readonly (readonly number[])[] = [
  [0.402, -1.174, -0.228, 0, 1],
  [-0.598, -0.174, -0.228, 0, 1],
  [-0.599, -1.175, 0.772, 0, 1],
  [0, 0, 0, 1, 0],
];

/**
 * Grayscale matrix — `MATRIX_GRAYSCALE` from `ColorDisplayService`.
 *
 * Every channel gets the same luminance. Android uses it when color correction is
 * at zero: Daltonizer has no monochromacy, so grayscale is a separate matrix, not
 * one of its modes.
 */
export const GRAYSCALE_MATRIX: readonly (readonly number[])[] = [
  [0.2126, 0.7152, 0.0722, 0, 0],
  [0.2126, 0.7152, 0.0722, 0, 0],
  [0.2126, 0.7152, 0.0722, 0, 0],
  [0, 0, 0, 1, 0],
];

type M3 = readonly (readonly number[])[];

function mul3(a: M3, b: M3): number[][] {
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]));
}

function add3(a: M3, b: M3): number[][] {
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][j] + b[i][j]));
}

function sub3(a: M3, b: M3): number[][] {
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][j] - b[i][j]));
}

function invert3(m: M3): number[][] {
  const w =
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = (a: number, b: number, c: number, e: number) => (a * e - b * c) / w;
  return [
    [d(m[1][1], m[1][2], m[2][1], m[2][2]), d(m[0][2], m[0][1], m[2][2], m[2][1]), d(m[0][1], m[0][2], m[1][1], m[1][2])],
    [d(m[1][2], m[1][0], m[2][2], m[2][0]), d(m[0][0], m[0][2], m[2][0], m[2][2]), d(m[0][2], m[0][0], m[1][2], m[1][0])],
    [d(m[1][0], m[1][1], m[2][0], m[2][1]), d(m[0][1], m[0][0], m[2][1], m[2][0]), d(m[0][0], m[0][1], m[1][0], m[1][1])],
  ];
}

const crossProduct = (a: number[], b: number[]) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const col = (m: M3, i: number) => [m[0][i], m[1][i], m[2][i]];

/** Linear RGB to XYZ, then XYZ to LMS — exactly as in `Daltonizer.cpp`. */
const RGB_XYZ: M3 = [
  [0.4124, 0.3576, 0.1805],
  [0.2126, 0.7152, 0.0722],
  [0.0193, 0.1192, 0.9505],
];
const XYZ_LMS: M3 = [
  [0.7328, 0.4296, -0.1624],
  [-0.7036, 1.6975, 0.0061],
  [0.003, 0.0136, 0.9834],
];

/**
 * Color-correction matrix — the algorithm from `Daltonizer.cpp` rewritten.
 *
 * Android has no ready matrix to copy here; it computes one every time: it projects
 * a color in LMS space onto the plane seen by an eye with a missing cone, computes
 * the difference between the original and seen color, and scatters it onto the
 * remaining cones. That's why there's an algorithm here too, not three numbers —
 * otherwise saturation, which the phone may have set to its own value, couldn't be
 * handled.
 *
 * `mode` is the raw setting value: the remainder modulo ten picks the deficiency
 * type, a value of ten or more means correction rather than simulation. The same
 * arithmetic sits in `SurfaceFlinger::onTransact`.
 */
export function colorBlindnessMatrix(mode: number, level: number): number[][] | null {
  const kind = ((mode % 10) + 10) % 10;
  if (kind < 1 || kind > 3) return null;

  const rgb2lms = mul3(XYZ_LMS, RGB_XYZ);
  const lms2rgb = invert3(rgb2lms);
  const lmsR = col(rgb2lms, 0);
  const lmsB = col(rgb2lms, 2);
  const lmsW = [0, 1, 2].map((i) => rgb2lms[i][0] + rgb2lms[i][1] + rgb2lms[i][2]);

  // Planes defined by black, white and — depending on the deficiency — blue or
  // red. Projecting along the missing cone's axis doesn't change what a person
  // with that deficiency sees.
  const p0 = crossProduct(lmsW, lmsB); // protanopia and deuteranopia
  const p1 = crossProduct(lmsW, lmsR); // tritanopia

  const projection: M3 =
    kind === 1
      ? [[0, -p0[1] / p0[0], -p0[2] / p0[0]], [0, 1, 0], [0, 0, 1]]
      : kind === 2
        ? [[1, 0, 0], [-p0[0] / p0[1], 0, -p0[2] / p0[1]], [0, 0, 1]]
        : [[1, 0, 0], [0, 1, 0], [-p1[0] / p1[2], -p1[1] / p1[2], 0]];

  const l = level;
  const scatter: M3 =
    mode < 10
      ? [[0, 0, 0], [0, 0, 0], [0, 0, 0]] // simulate the deficiency only, no correction
      : kind === 1
        ? [[1, 0, 0], [l, 1, 0], [l, 0, 1]]
        : kind === 2
          ? [[1, l, 0], [0, 1, 0], [0, l, 1]]
          : [[1, 0, l], [0, 1, l], [0, 0, 1]];

  const seen = mul3(projection, rgb2lms);
  const diff = sub3(rgb2lms, seen);
  const result = mul3(lms2rgb, add3(seen, mul3(scatter, diff)));

  return [...result.map((w) => [...w, 0, 0]), [0, 0, 0, 1, 0]];
}

type TransformName = Presentation['transforms'][number];

/**
 * Matrices to apply to the image, in the order the phone applies them.
 *
 * The order isn't arbitrary and isn't ours: SurfaceFlinger composes
 * `clientColorMatrix * saturation * daltonizer`, so color correction reaches the
 * pixel first. Among the matrices from `DisplayTransformManager` the higher level
 * comes earlier, and inversion (300) sits above grayscale (200). The SVG filter
 * feeds one step's output into the next's input, so the same order written here
 * gives the same result.
 */
export function simulationMatrices(presentation: Presentation | null): number[][][] {
  if (!SCREEN_PRESENTATION_ENABLED || !COLOR_SIM_ENABLED || !presentation) return [];

  const chain: number[][][] = [];
  if (presentation.colorBlindness) {
    const m = colorBlindnessMatrix(presentation.colorBlindness.mode, presentation.colorBlindness.level);
    if (m) chain.push(m);
  }
  if (presentation.transforms.includes('inversion')) {
    chain.push(INVERSION_MATRIX.map((w) => [...w]));
  }
  if (presentation.transforms.includes('grayscale')) {
    chain.push(GRAYSCALE_MATRIX.map((w) => [...w]));
  }
  return chain;
}

/**
 * Preview frame rounding, scaled to its width.
 *
 * The mask alone wasn't enough: it painted the corners black inside a frame rounded
 * its own way to 16 px, so instead of a rounded screen you saw four black wedges —
 * a foreign element not present on the phone. When the frame takes over the phone's
 * radius (here 118 px at 1080 px width, i.e. 11%), the wedges hide under its edge
 * and the preview looks like the screen it shows.
 */
export function frameRadius(
  presentation: Presentation | null,
  frameWidth: number | undefined,
  imageWidth: number,
  imageHeight: number,
  border = 0
): string | undefined {
  const shape = presentation?.shape;
  if (!SCREEN_PRESENTATION_ENABLED || !shape || !frameWidth) return undefined;
  if (!shapeMatches(shape, imageWidth, imageHeight)) return undefined;

  // The mask fills the area INSIDE the border, while `border-radius` is measured
  // from the OUTER edge — the inner clip's radius is smaller by the border. So we
  // scale the radius to the width inside the border and add the border back, so the
  // inner clip has exactly the mask radius. Without this a dark arc the width of the
  // border remains in the corner.
  const scale = (frameWidth - 2 * border) / shape.width;
  const { topLeft: topLeft, topRight: topRight, bottomRight: bottomRight, bottomLeft: bottomLeft } = shape.corners;
  if (topLeft + topRight + bottomRight + bottomLeft === 0) return undefined;

  return [topLeft, topRight, bottomRight, bottomLeft]
    .map((p) => `${Math.round(p * scale + border)}px`)
    .join(' ');
}

/** Which of the enabled transforms the preview actually reproduces. */
export function simulatedTransforms(presentation: Presentation | null): TransformName[] {
  if (simulationMatrices(presentation).length === 0) return [];
  const active = presentation?.transforms ?? [];
  const played: TransformName[] = ['inversion', 'grayscale'];
  if (presentation?.colorBlindness && colorBlindnessMatrix(presentation.colorBlindness.mode, presentation.colorBlindness.level)) {
    played.push('colorBlindness');
  }
  return active.filter((k) => played.includes(k));
}

/**
 * The `filter` value for the preview image — or nothing when there's nothing to
 * simulate.
 *
 * The filter sits on the canvas itself, not the frame: the mask drawn alongside
 * should stay black. A rounded corner is invisible regardless of what the phone
 * does with colors, so inverting it would be a mistake.
 */
export function imageFilter(presentation: Presentation | null): string | undefined {
  return simulationMatrices(presentation).length > 0 ? `url(#${FILTER_ID})` : undefined;
}

/**
 * The matrix chain composed into one — the WebGL shader takes a single matrix, not
 * a list of `feColorMatrix`. Order as in `simulationMatrices`: the first in the list
 * reaches the pixel first, so we compose `Mn · … · M1 · M0`. Returns 4×5 (RGBA +
 * offset) or `null` when there's nothing to apply. The SVG filter (`imageFilter`)
 * remains as a fallback when WebGL is unavailable — hence both side by side.
 */
export function combinedMatrix(presentation: Presentation | null): number[][] | null {
  const chain = simulationMatrices(presentation);
  if (chain.length === 0) return null;
  let result = identityMatrix5();
  for (const m of chain) result = mul5(do5(m), result);
  return result.slice(0, 4);
}

/** feColorMatrix 4×5 padded to a homogeneous 5×5 (bottom row [0,0,0,0,1]). */
function do5(m: number[][]): number[][] {
  return [...m.map((w) => [...w]), [0, 0, 0, 0, 1]];
}

function identityMatrix5(): number[][] {
  return [0, 1, 2, 3, 4].map((i) => [0, 1, 2, 3, 4].map((j) => (i === j ? 1 : 0)));
}

function mul5(a: number[][], b: number[][]): number[][] {
  return a.map((row) =>
    [0, 1, 2, 3, 4].map((j) => row.reduce((s, v, k) => s + v * b[k][j], 0))
  );
}

/**
 * How often we poll the state.
 *
 * Transforms are toggled by a human — sometimes from our own accessibility tab — so
 * the badge should catch up within a few seconds. The provider caches the read for
 * the same amount so that several viewers of one phone don't multiply adb calls.
 */
const POLL_INTERVAL_MS = 10_000;

/**
 * A signal that someone just changed color settings from our UI.
 *
 * Two things at once, both for the same reason: we know the phone's state changed,
 * so there's nothing to wait for. The preview reads it immediately instead of
 * catching up only on the next poll, and the window explains what the human is
 * about to see.
 *
 * A plain module rather than a context, because the sender (the accessibility tab)
 * and the receivers (the preview, the window) sit in different branches of the tree
 * with no common parent closer than the page.
 */
const refreshListeners = new Set<() => void>();
const windowListeners = new Set<(key: TransformName) => void>();

export function reportColorChange(key: TransformName | null): void {
  if (!SCREEN_PRESENTATION_ENABLED) return;
  refreshListeners.forEach((f) => f());
  if (key) windowListeners.forEach((f) => f(key));
}

export function useScreenPresentation(serial: string | undefined): Presentation | null {
  const [presentation, setPresentation] = useState<Presentation | null>(null);

  useEffect(() => {
    if (!SCREEN_PRESENTATION_ENABLED || !serial) return;

    let current = true;
    // Responses come back in any order, and we poll for two reasons at once: every
    // ten seconds and right after a settings toggle. A read sent just before a
    // change describes the state before it and can return later than the one after
    // the change — without this counter it rolled the preview back and the
    // simulation went off right after being turned on. Only the last question asked
    // counts.
    let lastRequest = 0;
    const read = async () => {
      const number = ++lastRequest;
      try {
        const data = await deviceApi.presentation(serial);
        if (current && number === lastRequest) setPresentation(data);
      } catch {
        // A momentary lack of response leaves the previous state. Clearing it would
        // make the badge flicker on every network hiccup, which is worse than info
        // ten seconds old.
      }
    };

    void read();
    const handle = setInterval(read, POLL_INTERVAL_MS);
    refreshListeners.add(read);
    return () => {
      current = false;
      clearInterval(handle);
      refreshListeners.delete(read);
    };
  }, [serial]);

  return presentation;
}

/** Path of a rectangle with the given corner radii. */
function roundedRect(
  width: number,
  height: number,
  r: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number }
): string {
  return [
    `M ${r.topLeft},0`,
    `H ${width - r.topRight}`,
    `A ${r.topRight},${r.topRight} 0 0 1 ${width},${r.topRight}`,
    `V ${height - r.bottomRight}`,
    `A ${r.bottomRight},${r.bottomRight} 0 0 1 ${width - r.bottomRight},${height}`,
    `H ${r.bottomLeft}`,
    `A ${r.bottomLeft},${r.bottomLeft} 0 0 1 0,${height - r.bottomLeft}`,
    `V ${r.topLeft}`,
    `A ${r.topLeft},${r.topLeft} 0 0 1 ${r.topLeft},0`,
    'Z',
  ].join(' ');
}

/**
 * Whether the shape matches what's visible in the preview.
 *
 * The shape describes the screen in its current orientation, while the stream may
 * already be rotated — drawing the mask then would put the rounding across the
 * image. Better to draw nothing than a falsehood, so we compare aspect ratios; the
 * margin comes from rounding when the stream is scaled.
 */
export function shapeMatches(
  shape: { width: number; height: number },
  imageWidth: number,
  imageHeight: number
): boolean {
  if (!imageWidth || !imageHeight) return false;
  const screen = shape.width / shape.height;
  const image = imageWidth / imageHeight;
  return Math.abs(screen - image) < 0.02;
}

/**
 * Everything we add on top of the preview image.
 *
 * Two things at once, because both concern the same canvas: the definition of the
 * filter simulating inversion (the filter itself is applied to the canvas by
 * `imageFilter`) and the screen-shape mask — rounded corners and the camera cutout.
 *
 * The mask is transparent to the pointer: under an invisible corner there's still
 * the phone's touchscreen, and a touch should reach it.
 */
export function ScreenOverlay({
  presentation,
  imageWidth,
  imageHeight,
}: {
  presentation: Presentation | null;
  imageWidth: number;
  imageHeight: number;
}) {
  if (!SCREEN_PRESENTATION_ENABLED) return null;

  const shape = presentation?.shape;
  const matches = shape ? shapeMatches(shape, imageWidth, imageHeight) : false;
  const corners = shape?.corners;
  const noRounding =
    !corners ||
    (corners.topLeft === 0 &&
      corners.topRight === 0 &&
      corners.bottomRight === 0 &&
      corners.bottomLeft === 0);
  const mask = shape && matches && !(noRounding && !shape.cutout) ? shape : null;
  const matrices = simulationMatrices(presentation);
  const filter = matrices.length > 0;
  if (!mask && !filter) return null;

  return (
    <>
      {filter && (
        /*
          The filter lives in a zero-size SVG — it draws nothing, only exposes a
          definition the image style refers to.

          `colorInterpolationFilters="sRGB"` is required here, not cosmetic: SVG
          computes filters in linear space by default, while Android applies the
          matrix directly to the buffer values — which is exactly why it switches the
          screen to unmanaged mode. Without this, 50% gray would come out as 90% and
          the image would diverge from the phone.
        */
        <svg className="absolute h-0 w-0" aria-hidden="true">
          <filter id={FILTER_ID} colorInterpolationFilters="sRGB">
            {matrices.map((matrix, i) => (
              <feColorMatrix
                key={i}
                type="matrix"
                values={matrix.map((row) => row.join(' ')).join(' ')}
              />
            ))}
          </filter>
        </svg>
      )}
      {mask && <ShapeMask shape={mask} />}
    </>
  );
}

/** Just the mask drawing — split out so the overlay reads at a glance. */
function ShapeMask({ shape }: { shape: NonNullable<Presentation['shape']> }) {
  const { width: width, height: height, corners: corners, cutout: cutout } = shape;
  const noRounding =
    corners.topLeft === 0 &&
    corners.topRight === 0 &&
    corners.bottomRight === 0 &&
    corners.bottomLeft === 0;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      {/*
        Even-odd rule: the full-screen rectangle minus the rounded rectangle leaves
        painted only what the panel doesn't show.
      */}
      {!noRounding && (
        <path
          fill="#000"
          fillRule="evenodd"
          d={`M 0,0 H ${width} V ${height} H 0 Z ${roundedRect(
            width,
            height,
            corners
          )}`}
        />
      )}
      {cutout && (
        /*
          The path comes straight from Android — its cutout notation is a subset of
          SVG. The transform only positions it: the scale converts dp to pixels, the
          translation moves the origin to where the marker pointed (`@left`,
          `@right`, `@bottom`).
        */
        <path
          fill="#000"
          d={cutout.path}
          transform={`translate(${cutout.offsetX},${cutout.offsetY}) scale(${cutout.scale})`}
        />
      )}
    </svg>
  );
}

const TRANSFORM_NAMES: Record<
  Presentation['transforms'][number],
  TranslationKey
> = {
  inversion: 'presentation.inversion',
  grayscale: 'presentation.grayscale',
  colorBlindness: 'presentation.colorBlindness',
  dimming: 'presentation.dimming',
  blueLight: 'presentation.blueLight',
};

/**
 * Badge about a color transform the preview doesn't show.
 *
 * It appears only when the phone actually applies something — otherwise it would be
 * a fixture nobody reads after a week.
 */
export function TransformBadge({
  presentation,
}: {
  presentation: Presentation | null;
}) {
  const t = useT();
  if (!SCREEN_PRESENTATION_ENABLED) return null;

  const active = presentation?.transforms ?? [];

  /**
   * Two different messages, because these are two different situations.
   *
   * Inversion the preview fakes, so the image matches the phone — but it's a fake,
   * and the human should know before pasting a screenshot into a report. The rest it
   * doesn't fake at all, so it must warn about that. Folding both into one sentence
   * would force guessing which is which.
   */
  const simulated = simulatedTransforms(presentation);
  const unmapped = active.filter((k) => !simulated.includes(k));
  const name = (k: TransformName) => t(TRANSFORM_NAMES[k]);

  return (
    /*
      Above the image, not below: the "this is a simulation" line should land before
      the human starts judging colors. Below the phone frame it was read only after
      the fact, if at all.

      The height is fixed, even when there's nothing to show. The badge appearing
      used to take 26 px from the preview area, so the phone shrank from 415x900 to
      403x874 the moment inversion was turned on — and the phone's image should look
      the same regardless of what happens to be on. The price is a permanently
      reserved strip; a size that jumps on every toggle is worse.
    */
    <div className="mb-1 flex h-6 flex-shrink-0 items-center justify-center gap-2 overflow-hidden">
      {simulated.length > 0 && (
        <span
          title={t('presentation.simulationExplain')}
          className="whitespace-nowrap rounded border border-info-border bg-info-surface px-2 py-0.5 text-xs text-info-content"
        >
          {t('presentation.simulation', { list: simulated.map(name).join(', ') })}
        </span>
      )}
      {unmapped.length > 0 && (
        <span
          title={t('presentation.badgeExplain')}
          className="whitespace-nowrap rounded border border-warn-border bg-warn-surface px-2 py-0.5 text-xs text-warn-content"
        >
          {t('presentation.badge', { list: unmapped.map(name).join(', ') })}
        </span>
      )}
    </div>
  );
}

function windowKey(user: string | undefined): string {
  return `mdf.symulacja.wyjasnienie:${user ?? 'anon'}`;
}

/**
 * Explanation after turning simulation on.
 *
 * The badge over the image says "a simulation", but it says it in three words and
 * explains nothing on first contact. Someone who has just turned on inversion and
 * sees it in the preview may reasonably think they're looking at the phone — and
 * they're not. The window appears once, at the moment it's turned on, and says three
 * things: where this image comes from, that it appears with a delay, and that
 * screenshots don't contain it.
 *
 * It doesn't block the toggle: the setting goes to the phone whether or not anyone
 * reads it. This is an explanation, not consent.
 */
export function SimulationWindow({ user }: { user?: string }) {
  const t = useT();
  const [key, setKey] = useState<TransformName | null>(null);
  const [dontShow, setDontShow] = useState(false);

  function close() {
    if (dontShow) {
      try {
        localStorage.setItem(windowKey(user), '1');
      } catch {
        // Private window or blocked site data — the choice won't survive a refresh,
        // but closing should work either way.
      }
    }
    setKey(null);
  }

  useEffect(() => {
    const show = (k: TransformName) => {
      try {
        if (localStorage.getItem(windowKey(user)) === '1') return;
      } catch {
        // We can't tell if the human has seen this — better to show it twice than
        // not at all.
      }
      setDontShow(false);
      setKey(k);
    };
    windowListeners.add(show);
    return () => {
      windowListeners.delete(show);
    };
  }, [user]);

  useEffect(() => {
    if (!key) return;
    const listen = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  });

  if (!SCREEN_PRESENTATION_ENABLED || !key) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mdf-okno-symulacji-tytul"
        className="max-w-lg rounded-xl border border-border-subtle bg-surface p-5 shadow-2xl"
        // Clicking the content must not close the window — only the backdrop closes it.
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="mdf-okno-symulacji-tytul" className="text-base font-bold text-content">
          {t('presentation.windowTitle', { name: t(TRANSFORM_NAMES[key]) })}
        </h2>
        <p className="mt-2 text-sm text-content-muted">{t('presentation.windowSource')}</p>
        <p className="mt-2 text-sm text-content-muted">{t('presentation.windowHow')}</p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-content-muted">
          <li>{t('presentation.windowDelay')}</li>
          <li>{t('presentation.windowArtifacts')}</li>
          <li>{t('presentation.windowConfidence')}</li>
        </ul>
        <div className="mt-4 flex items-center justify-between gap-4">
          <label className="flex items-center gap-2 text-xs text-content-muted">
            <input
              type="checkbox"
              checked={dontShow}
              onChange={(e) => setDontShow(e.target.checked)}
            />
            {t('presentation.windowDontShow')}
          </label>
          <button
            type="button"
            autoFocus
            onClick={close}
            className="rounded-lg bg-brand-navy px-3 py-1.5 text-sm font-medium text-white"
          >
            {t('presentation.windowGotIt')}
          </button>
        </div>
      </div>
    </div>
  );
}
