import { describe, it, expect } from 'vitest';
import { planAudioPlayback, MAX_AUDIO_LEAD_S } from '../src/components/device/audio-schedule.js';

/**
 * Audio queue.
 *
 * An Opus frame lasts 20 ms, so the numbers below are on that scale.
 * The key property: latency must not become permanent.
 */
describe('Planowanie odtwarzania dźwięku', () => {
  const FRAME = 0.02;

  it('układa ramki jedna za drugą', () => {
    const a = planAudioPlayback(1.0, 0, FRAME);
    expect(a.playAt).toBe(1.0);

    const b = planAudioPlayback(1.005, a.nextTime, FRAME);
    expect(b.playAt).toBe(1.02);
    expect(b.dropBacklog).toBe(false);
  });

  it('nie cofa odtwarzania w przeszłość', () => {
    // After a gap the queue is older than the clock; playing "backwards" doesn't exist.
    const plan = planAudioPlayback(5.0, 4.5, FRAME);
    expect(plan.playAt).toBe(5.0);
  });

  it('porzuca zaległość, gdy kolejka urosła', () => {
    // Half a second of scheduled audio is already an audible lag of speech
    // behind the image.
    const plan = planAudioPlayback(10.0, 10.5, FRAME);
    expect(plan.dropBacklog).toBe(true);
    expect(plan.playAt).toBe(10.0);
    expect(plan.nextTime).toBe(10.02);
  });

  it('nie porzuca przy niewielkim wyprzedzeniu', () => {
    // A buffer of a few frames is needed so the audio doesn't crackle.
    const plan = planAudioPlayback(10.0, 10.1, FRAME);
    expect(plan.dropBacklog).toBe(false);
  });

  it('opóźnienie nie utrwala się mimo powtarzających się zatorów', () => {
    // A stall every few frames: without dropping the backlog the lead would grow
    // without bound. This is exactly that bug.
    let next = 0;
    let clock = 0;
    let max = 0;

    for (let i = 0; i < 500; i++) {
      // The decoder emits frames faster than time passes — that's what catching up
      // after a brief stall looks like.
      clock += FRAME * 0.8;
      const plan = planAudioPlayback(clock, next, FRAME);
      next = plan.nextTime;
      max = Math.max(max, next - clock);
    }

    expect(max).toBeLessThanOrEqual(MAX_AUDIO_LEAD_S + FRAME);
  });

  it('próg da się zmienić', () => {
    expect(planAudioPlayback(1, 1.05, FRAME, 0.02).dropBacklog).toBe(true);
    expect(planAudioPlayback(1, 1.05, FRAME, 1).dropBacklog).toBe(false);
  });
});
