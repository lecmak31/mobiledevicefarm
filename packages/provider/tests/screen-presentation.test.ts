import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeShell } from '../src/android/shell.js';
import {
  readPresentation,
  forgetPresentation,
  parseColorBlindness,
  parseShape,
  parseTransforms,
  parseCutout,
  extractBuiltinDisplay,
} from '../src/android/screen-presentation.js';

vi.mock('../src/android/shell.js', () => ({ executeShell: vi.fn() }));

/**
 * Screen shape and color transforms.
 *
 * All input comes from `dumpsys window displays` on farm phones - four different
 * cutout-spec variants, because Android has no single format here and each vendor
 * landed on a different one.
 */

const PIXEL = `
  Display: mDisplayId=0
    init=1080x2424 420dpi mMinSizeOfResizeableTaskDp=220 cur=1080x2424 app=1080x2424
      mDisplayCutout=DisplayCutout{insets=Rect(0, 173 - 0, 0) cutoutPathParserInfo={CutoutPathParserInfo{displayWidth=1080 displayHeight=2424 density={2.625} cutoutSpec={m 581.5,86 a 42,42 0 0 0 -84,0 42,42 0 0 0 84,0 z @left} rotation={0}}}}
      mRoundedCorners=RoundedCorners{[RoundedCorner{position=TopLeft, radius=138, center=Point(138, 138)}, RoundedCorner{position=TopRight, radius=138, center=Point(942, 138)}, RoundedCorner{position=BottomRight, radius=138, center=Point(942, 2286)}, RoundedCorner{position=BottomLeft, radius=138, center=Point(138, 2286)}]}
`;

const SAMSUNG = `
  Display: mDisplayId=0
    init=1080x2340 450dpi mMinSizeOfResizeableTaskDp=220 cur=1080x2340 app=1080x2340
    initCutout=DisplayCutout{insets=Rect(0, 89 - 0, 0) cutoutPathParserInfo={CutoutPathParserInfo{displayWidth=1080 displayHeight=2340 density={2.8125} cutoutSpec={M 0,0 M 0,8.177777777777778 a 11.73333333333333,11.73333333333333 0 1,0 0,23.46666666666667 a 11.73333333333333,11.73333333333333 0 1,0 0,-23.46666666666667 Z @dp} rotation={0}}}}
    initRoundedCorners=RoundedCorners{[RoundedCorner{position=TopLeft, radius=118, center=Point(118, 118)}, RoundedCorner{position=TopRight, radius=118, center=Point(962, 118)}, RoundedCorner{position=BottomRight, radius=118, center=Point(962, 2222)}, RoundedCorner{position=BottomLeft, radius=118, center=Point(118, 2222)}]}
    baseRoundedCorners=null
`;

/**
 * A virtual display listed BEFORE the built-in one - this is what the Xiaomi dump
 * looks like. The first `init=` in the whole dump said 360x800, but the phone is
 * 1080x2400.
 */
const XIAOMI_WITH_VIRTUAL_SCREEN = `
  Display: mDisplayId=2
    init=360x800 1dpi cur=360x800 app=360x800
      mRoundedCorners=RoundedCorners{[RoundedCorner{position=TopLeft, radius=0, center=Point(0, 0)}]}
  Display: mDisplayId=0
    init=1280x2772 520dpi cur=1280x2772 app=1280x2772
      mDisplayCutout=DisplayCutout{cutoutPathParserInfo={CutoutPathParserInfo{cutoutSpec={M 0,0 H -33 V 152 H 33 V 0 H 0 Z} rotation={0}}}}
      mRoundedCorners=RoundedCorners{[RoundedCorner{position=TopLeft, radius=156, center=Point(156, 156)}, RoundedCorner{position=TopRight, radius=156, center=Point(1124, 156)}, RoundedCorner{position=BottomRight, radius=156, center=Point(1124, 2616)}, RoundedCorner{position=BottomLeft, radius=156, center=Point(156, 2616)}]}
`;

describe('Screen shape', () => {
  it('reads dimensions, corners and cutout', () => {
    const k = parseShape(PIXEL)!;
    expect(k.width).toBe(1080);
    expect(k.height).toBe(2424);
    expect(k.corners).toEqual({
      topLeft: 138,
      topRight: 138,
      bottomRight: 138,
      bottomLeft: 138,
    });
    expect(k.cutout?.path).toBe('m 581.5,86 a 42,42 0 0 0 -84,0 42,42 0 0 0 84,0 z');
  });

  it('takes the built-in display, not the first one listed', () => {
    // The virtual display comes first in the dump and has its own, smaller
    // dimensions. Taking the first `init=` would give a mask for a display no one
    // is watching.
    expect(extractBuiltinDisplay(XIAOMI_WITH_VIRTUAL_SCREEN)).not.toContain('360x800');
    const k = parseShape(XIAOMI_WITH_VIRTUAL_SCREEN)!;
    expect(k.width).toBe(1280);
    expect(k.corners.topLeft).toBe(156);
  });

  it('reads corners even when the dump lists several sets', () => {
    // Samsung provides `initRoundedCorners` and `baseRoundedCorners=null` -
    // searching by field name would hit the empty one.
    expect(parseShape(SAMSUNG)!.corners.bottomRight).toBe(118);
  });

  it('a dump without a display description does not break the read', () => {
    expect(parseShape('WINDOW MANAGER DISPLAYS (dumpsys window displays)')).toBeNull();
  });
});

describe('Cutout placement', () => {
  it('leaves pixels from the left edge unconverted', () => {
    const w = parseCutout(
      'm 581.5,86 a 42,42 0 0 0 -84,0 42,42 0 0 0 84,0 z @left',
      1080,
      2424,
      420
    )!;
    expect(w.scale).toBe(1);
    expect(w.offsetX).toBe(0);
    expect(w.path.endsWith('z')).toBe(true);
  });

  it('without a marker counts from the center of the top edge', () => {
    // Hence the negative `x` in the Xiaomi spec: `H -33` is 33 pixels left of center.
    const w = parseCutout('M 0,0 H -33 V 152 H 33 V 0 H 0 Z', 1280, 2772, 520)!;
    expect(w.offsetX).toBe(640);
    expect(w.scale).toBe(1);
  });

  it('converts dp using the screen density', () => {
    // 450 dpi is 2.8125 pixels per dp - exactly what Android reports in the same
    // dump as `density={2.8125}`.
    const w = parseCutout('M 0,0 a 11.7,11.7 0 1,0 0,23.4 Z @dp', 1080, 2340, 450)!;
    expect(w.scale).toBe(2.8125);
    expect(w.offsetX).toBe(540);
  });

  it('an empty spec means no cutout', () => {
    expect(parseCutout('', 1080, 2340, 450)).toBeNull();
  });
});

describe('Display color transforms', () => {
  const reading = (...w: (string | number)[]) => w.join('\n');

  it('nothing enabled', () => {
    expect(parseTransforms(reading(0, 0, 12, 'null', 'null'))).toEqual([]);
  });

  it('detects inversion', () => {
    expect(parseTransforms(reading(1, 0, 12, 'null', 'null'))).toEqual(['inversion']);
  });

  it('tells grayscale apart from color-blindness correction', () => {
    // The same switch, two different messages for a human: zero means "show
    // monochrome" (how bedtime mode works), while a positive value is correction
    // for a specific color-vision deficiency.
    expect(parseTransforms(reading(0, 1, 0, 'null', 'null'))).toEqual(['grayscale']);
    expect(parseTransforms(reading(0, 1, 12, 'null', 'null'))).toEqual(['colorBlindness']);
  });

  it('collects everything enabled at once', () => {
    expect(parseTransforms(reading(1, 1, 11, 1, 1))).toEqual([
      'inversion',
      'colorBlindness',
      'dimming',
      'blueLight',
    ]);
  });

  it('unset values mean disabled, not enabled', () => {
    // `settings get` on an unset key prints `null` - treating that as true would
    // light the badge on every farm phone.
    expect(parseTransforms(reading('null', 'null', 'null', 'null', 'null'))).toEqual([]);
  });

  it('a truncated read does not break detection', () => {
    expect(parseTransforms('1')).toEqual(['inversion']);
    expect(parseTransforms('')).toEqual([]);
  });
});

/**
 * Color-correction mode.
 *
 * A single setting carries three pieces of information at once - the deficiency
 * type, whether Android should fix it or simulate it, and (in a separate key) the
 * correction strength. The same arithmetic lives in `SurfaceFlinger::onTransact`.
 */
describe('Color correction mode', () => {
  const reading = (...w: (string | number)[]) => w.join('\n');

  it('reads the mode and saturation', () => {
    expect(parseColorBlindness(reading(0, 1, 12, 'null', 'null', 4))).toEqual({
      mode: 12,
      level: 0.4,
    });
  });

  it('without a saturation set takes the SurfaceFlinger default', () => {
    // `Daltonizer` starts at 0.7 and `setLevel` rejects negative values, so a
    // phone without this key corrects at exactly that strength.
    expect(parseColorBlindness(reading(0, 1, 11, 'null', 'null', 'null'))?.level).toBe(0.7);
    expect(parseColorBlindness(reading(0, 1, 11, 'null', 'null', -1))?.level).toBe(0.7);
  });

  it('disabled correction has no mode', () => {
    expect(parseColorBlindness(reading(0, 0, 12, 'null', 'null', 'null'))).toBeNull();
  });

  it('grayscale is not returned here as a correction', () => {
    // Zero means monochrome, which the Daltonizer doesn't handle - Android then
    // applies a separate luminance matrix.
    expect(parseColorBlindness(reading(0, 1, 0, 'null', 'null', 'null'))).toBeNull();
  });

  it('a truncated read does not break detection', () => {
    expect(parseColorBlindness('0\n1\n12')).toEqual({ mode: 12, level: 0.7 });
    expect(parseColorBlindness('')).toBeNull();
  });
});

/**
 * The read cache vs. toggling settings.
 *
 * A read goes through the phone's shell and takes time. If someone changes
 * inversion during it, the answer already describes something untrue - and the
 * cache would hold it for the next ten seconds, so the simulation went dark right
 * after being turned on.
 */
describe('Presentation cache', () => {
  const tracker = {} as never;
  const ENABLED = '1\n0\n-1\n0\n0\nnull';
  const DISABLED = '0\n0\n-1\n0\n0\nnull';

  beforeEach(() => {
    forgetPresentation();
    vi.mocked(executeShell).mockReset();
  });

  it('does not cache a read that started before invalidation', async () => {
    let response: (v: string) => void = () => {};
    vi.mocked(executeShell).mockImplementation((_t, _s, command) => {
      if (command.startsWith('dumpsys')) return Promise.resolve('');
      return new Promise<string>((res) => { response = res; });
    });

    // The in-flight read still sees the state from before the toggle...
    const inFlight = readPresentation(tracker, 'S1');
    forgetPresentation('S1');
    response(DISABLED);
    expect((await inFlight).transforms).toEqual([]);

    // ...but doesn't leave it in the cache: the next question goes to the phone.
    vi.mocked(executeShell).mockImplementation((_t, _s, command) =>
      Promise.resolve(command.startsWith('dumpsys') ? '' : ENABLED)
    );
    expect((await readPresentation(tracker, 'S1')).transforms).toEqual(['inversion']);
  });

  /**
   * The fallback to the last known answer applies to expiry, not invalidation.
   * After a settings toggle the old value is precisely the one we know to be
   * untrue - which is why the cache discards it.
   */
  it('keeps the last known answer when the shell is unavailable', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(executeShell).mockImplementation((_t, _s, command) =>
        Promise.resolve(command.startsWith('dumpsys') ? '' : ENABLED)
      );
      expect((await readPresentation(tracker, 'S2')).transforms).toEqual(['inversion']);

      vi.advanceTimersByTime(11_000);
      vi.mocked(executeShell).mockImplementation((_t, _s, command) =>
        command.startsWith('dumpsys') ? Promise.resolve('') : Promise.reject(new Error('timeout'))
      );

      // A failed read means "unknown", not "the user has nothing enabled".
      expect((await readPresentation(tracker, 'S2')).transforms).toEqual(['inversion']);
    } finally {
      vi.useRealTimers();
    }
  });
});
