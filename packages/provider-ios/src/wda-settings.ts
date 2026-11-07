/**
 * Settings the provider sets in WebDriverAgent after it starts.
 *
 * `animationCoolOffTimeout: 0`: after every W3C gesture WDA otherwise holds the
 * reply until the app's animations settle (default up to 2 s). The farm sends
 * gestures one after another, so a swipe on the home screen took ~1.5 s instead
 * of ~1 s (measured on iPhone 17 / iOS 26). The tester sees the result in the
 * preview anyway — nothing waits on "idle" here.
 */
export function wdaSettings(cfg: { MJPEG_FRAMERATE: number; MJPEG_QUALITY: number; MJPEG_SCALING: number }) {
  return {
    mjpegServerFramerate: cfg.MJPEG_FRAMERATE,
    mjpegServerScreenshotQuality: cfg.MJPEG_QUALITY,
    mjpegScalingFactor: cfg.MJPEG_SCALING,
    animationCoolOffTimeout: 0,
  };
}
