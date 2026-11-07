import { describe, it, expect } from 'vitest';
import { wdaSettings } from '../src/wda-settings.js';

describe('Ustawienia WDA', () => {
  it('gest nie czeka na koniec animacji, a MJPEG bierze wartości z konfiguracji', () => {
    expect(wdaSettings({ MJPEG_FRAMERATE: 30, MJPEG_QUALITY: 35, MJPEG_SCALING: 100 })).toEqual({
      mjpegServerFramerate: 30,
      mjpegServerScreenshotQuality: 35,
      mjpegScalingFactor: 100,
      animationCoolOffTimeout: 0,
      waitForIdleTimeout: 0,
    });
  });
});
