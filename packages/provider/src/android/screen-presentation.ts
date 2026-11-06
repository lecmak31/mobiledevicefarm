import type { DeviceTracker } from '../tracker.js';
import { executeShell } from './shell.js';

/**
 * What the phone shows that the preview can't reproduce.
 *
 * The browser's image comes from SurfaceFlinger's layer stack. The display then
 * does two more things to it that aren't in that image:
 *
 * 1. Applies a color matrix — inversion, grayscale, color-blindness correction,
 *    dimming, blue-light filter. Measured: `screencap` and the scrcpy mirror then
 *    show identical pixels to before it was enabled, and scrcpy's author confirms
 *    this in issue #603. It can't be reproduced, so the preview should at least
 *    report it.
 * 2. Physically masks part of the image — rounded corners and the camera cutout.
 *    The capture is a full rectangle: the corner pixel `(0,0)` carries the app's
 *    color even though a human never sees it. This one we can honor, because
 *    Android reports the exact shape.
 *
 * This file reads both. Everything about presenting these two things lives here
 * and in a twin module in the UI, so it can be turned off in one place.
 */

export interface CornerRadii {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

/**
 * Camera cutout, ready to draw.
 *
 * `path` is an SVG path straight from Android — its cutout spec is a subset of
 * SVG, so there's no need to compute the geometry ourselves. It only needs to be
 * placed: `scale` converts units (Android is sometimes in dp), and
 * `offsetX`/`offsetY` move the origin to where the `@left`, `@right`, or
 * `@bottom` tag points.
 */
export interface Cutout {
  path: string;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface ScreenShape {
  width: number;
  height: number;
  corners: CornerRadii;
  cutout: Cutout | null;
}

/** Color transforms applied by the display, by name. */
export type ColorTransform =
  | 'inversion'
  | 'grayscale'
  | 'colorBlindness'
  | 'dimming'
  | 'blueLight';

/**
 * Color-correction setting in the form SurfaceFlinger understands.
 *
 * `mode` is the raw `accessibility_display_daltonizer` value: its remainder mod
 * ten picks the deficiency type (1 protanomaly, 2 deuteranomaly, 3 tritanomaly),
 * and a value of ten or more means correction rather than simulation. `level` is
 * the correction saturation in the 0–1 range; a phone without this setting stays
 * at 0.7, the Daltonizer default.
 */
export interface ColorBlindness {
  mode: number;
  level: number;
}

export interface Presentation {
  shape: ScreenShape | null;
  transforms: ColorTransform[];
  colorBlindness: ColorBlindness | null;
}

/**
 * Settings read in a single shell call.
 *
 * Order matters — we identify each result by line number, since `settings get`
 * doesn't print the key name. Each call is a separate process on the phone
 * (~150 ms), so the read is cached higher up.
 */
export const SETTINGS_KEYS = [
  'accessibility_display_inversion_enabled',
  'accessibility_display_daltonizer_enabled',
  'accessibility_display_daltonizer',
  'reduce_bright_colors_activated',
  'night_display_activated',
  'accessibility_display_daltonizer_saturation_level',
] as const;

export const SETTINGS_CMD = SETTINGS_KEYS.map(
  (k) => `settings get secure ${k}`
).join('; ');

/**
 * The `accessibility_display_daltonizer` value for grayscale.
 *
 * The same switch handles two different things: zero means "show monochrome"
 * (how the bedtime-mode grayscale works), while positive values are correction
 * for a specific color-vision deficiency. To a human these are two different
 * messages, so we tell them apart here, not in the UI.
 */
const DALTONIZER_GRAYSCALE = 0;

function count(row: string | undefined): number | null {
  if (!row) return null;
  const t = row.trim();
  if (!t || t === 'null') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function parseTransforms(cmdOutput: string): ColorTransform[] {
  const w = cmdOutput.split('\n').map((l) => l.trim());
  const [inversion, colorBlindnessOn, colorBlindnessMode, dimming, blueLight] = [
    count(w[0]),
    count(w[1]),
    count(w[2]),
    count(w[3]),
    count(w[4]),
  ];

  const active: ColorTransform[] = [];
  if (inversion === 1) active.push('inversion');
  if (colorBlindnessOn === 1) {
    active.push(colorBlindnessMode === DALTONIZER_GRAYSCALE ? 'grayscale' : 'colorBlindness');
  }
  if (dimming === 1) active.push('dimming');
  if (blueLight === 1) active.push('blueLight');
  return active;
}

/** Default correction saturation in SurfaceFlinger when the phone set nothing. */
const DEFAULT_SATURATION = 0.7;

/**
 * Color-correction mode and saturation — or `null` when correction is off.
 *
 * Grayscale (value zero) deliberately doesn't come back here as color-blindness:
 * the Daltonizer doesn't handle it, Android applies a separate luminance matrix.
 */
export function parseColorBlindness(cmdOutput: string): ColorBlindness | null {
  const w = cmdOutput.split('\n').map((l) => l.trim());
  if (count(w[1]) !== 1) return null;

  const mode = count(w[2]);
  if (mode === null || mode <= 0) return null;

  const saturation = count(w[5]);
  return {
    mode: mode,
    level: saturation !== null && saturation >= 0 ? saturation / 10 : DEFAULT_SATURATION,
  };
}

/**
 * Extracts the built-in display's section from `dumpsys window displays`.
 *
 * The dump describes every display, including virtual ones — which are sometimes
 * listed first and have their own, smaller dimensions. Checked on Xiaomi: the
 * first `init=` in the dump said 360x800 while the phone is 1080x2400.
 */
export function extractBuiltinDisplay(capture: string): string {
  const start = capture.indexOf('Display: mDisplayId=0');
  if (start === -1) return capture;
  const next = capture.indexOf('Display: mDisplayId=', start + 1);
  return next === -1 ? capture.slice(start) : capture.slice(start, next);
}

/**
 * Splits Android's cutout spec into a path and its placement.
 *
 * The spec is an SVG path with tags appended. Without a tag the origin sits at
 * the center of the top edge (hence negative `x` on the left side of the hole),
 * `@left` and `@right` move it to the edges, `@bottom` to the bottom, and `@dp`
 * says the coordinates are in dp, not pixels.
 *
 * Checked on four variants from the farm: pixels from the left (Pixel), pixels
 * from the center (Xiaomi), dp from the center (Samsung), and an empty spec.
 */
export function parseCutout(
  spec: string,
  screenWidth: number,
  screenHeight: number,
  dpi: number
): Cutout | null {
  const raw = spec.trim();
  if (!raw) return null;

  const tags: string[] = raw.match(/@\w+/g) ?? [];
  const path = raw.replace(/@\w+/g, '').trim();
  if (!path) return null;

  const ma = (z: string) => tags.includes(z);
  return {
    path: path,
    // 160 dpi is one dp per pixel — Android's density baseline.
    scale: ma('@dp') ? dpi / 160 : 1,
    offsetX: ma('@left') ? 0 : ma('@right') ? screenWidth : screenWidth / 2,
    offsetY: ma('@bottom') ? screenHeight : 0,
  };
}

export function parseShape(capture: string): ScreenShape | null {
  const screen = extractBuiltinDisplay(capture);

  const dims = screen.match(/init=(\d+)x(\d+)\s+(\d+)dpi/);
  if (!dims) return null;
  const screenWidth = Number(dims[1]);
  const screenHeight = Number(dims[2]);
  const dpi = Number(dims[3]);

  // The dump lists several corner sets (current, initial, base) and some are
  // empty — we take the first one that has anything.
  const corners: Record<string, number> = {};
  for (const [, pos, radius] of screen.matchAll(
    /RoundedCorner\{position=(\w+),\s*radius=(\d+)/g
  )) {
    if (!(pos in corners)) corners[pos] = Number(radius);
  }

  const spec = screen.match(/cutoutSpec=\{([^}]*)\}/);

  return {
    width: screenWidth,
    height: screenHeight,
    corners: {
      topLeft: corners.TopLeft ?? 0,
      topRight: corners.TopRight ?? 0,
      bottomRight: corners.BottomRight ?? 0,
      bottomLeft: corners.BottomLeft ?? 0,
    },
    cutout: spec ? parseCutout(spec[1], screenWidth, screenHeight, dpi) : null,
  };
}

/**
 * The screen shape doesn't change until the phone rotates, and the read costs
 * 20 kB and ~170 ms. We keep it for five minutes; the UI detects rotation anyway
 * by comparing the aspect ratio with the stream image.
 */
const SHAPE_TTL_MS = 5 * 60_000;
/**
 * Transforms change on human demand — including from our own accessibility tab —
 * so the cache is short. The point is to keep several viewers of the same phone
 * from multiplying reads, not to save time.
 */
const TRANSFORM_TTL_MS = 10_000;

interface Entry<T> {
  value: T;
  expiresAt: number;
}

const shapeBuffer = new Map<string, Entry<ScreenShape | null>>();
const transformBuffer = new Map<
  string,
  Entry<{ list: ColorTransform[]; colorBlindness: ColorBlindness | null }>
>();

/**
 * Cache generation number, bumped on every invalidation.
 *
 * A read takes as long as the phone's shell — a few hundred ms. If someone
 * toggles inversion during that window, the answer to an earlier question already
 * describes something untrue; caching it masked the fresh change for another ten
 * seconds and made the simulation look like it flickered on and off. One shared
 * counter across all phones is enough here: invalidating another phone's read
 * costs one extra shell call and only happens when settings are toggled.
 */
let generation = 0;

async function fromBuffer<T>(
  buffer: Map<string, Entry<T>>,
  key: string,
  ttlMs: number,
  reading: () => Promise<T>
): Promise<T> {
  const now = Date.now();
  const entry = buffer.get(key);
  if (entry && entry.expiresAt > now) return entry.value;

  const mine = generation;
  const value = await reading();
  if (generation === mine) buffer.set(key, { value: value, expiresAt: now + ttlMs });
  return value;
}

/** For tests and for cleanup after a phone disconnects. */
export function forgetPresentation(serial?: string): void {
  generation += 1;
  if (serial === undefined) {
    shapeBuffer.clear();
    transformBuffer.clear();
    return;
  }
  shapeBuffer.delete(serial);
  transformBuffer.delete(serial);
}

export async function readPresentation(
  tracker: DeviceTracker,
  serial: string
): Promise<Presentation> {
  const [shape, transforms] = await Promise.all([
    fromBuffer(shapeBuffer, serial, SHAPE_TTL_MS, async () => {
      try {
        return parseShape(await executeShell(tracker, serial, 'dumpsys window displays'));
      } catch {
        // Without a shape there's no mask, but the badge still makes sense.
        return null;
      }
    }),
    fromBuffer(transformBuffer, serial, TRANSFORM_TTL_MS, async () => {
      try {
        const cmdOutput = await executeShell(tracker, serial, SETTINGS_CMD);
        return { list: parseTransforms(cmdOutput), colorBlindness: parseColorBlindness(cmdOutput) };
      } catch {
        // A failed read means "unknown", but an empty list means "nothing
        // enabled" and no one downstream can tell them apart — the badge and
        // simulation just disappear. The shell can fail to answer in time exactly
        // when the stream is running, so we stick with the last known answer.
        // It's safe, because every settings write invalidates the cache.
        const known = transformBuffer.get(serial);
        if (known) return known.value;
        return { list: [] as ColorTransform[], colorBlindness: null };
      }
    }),
  ]);

  return { shape: shape, transforms: transforms.list, colorBlindness: transforms.colorBlindness };
}
