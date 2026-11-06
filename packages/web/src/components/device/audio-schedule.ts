/**
 * Scheduling audio playback from the device.
 *
 * Each Opus frame is 20 ms, so stacking them back-to-back is natural — until
 * playback falls behind once (e.g. after a browser tab switch or a brief decoder
 * stall). A queue arranged "always after the previous one" never recovers: the lag
 * becomes permanent and grows with each stall, heard as screen-reader speech
 * lagging by whole sentences while the phone has long moved on.
 *
 * So we track how far ahead the queue reaches; above a threshold we drop the
 * backlog and jump back to the present — better to lose half a second of audio
 * than hear a description of a screen that's gone.
 */

/** How much audio may be scheduled ahead, in seconds. */
export const MAX_AUDIO_LEAD_S = 0.3;

export interface AudioPlan {
  /** When to start the current chunk (in AudioContext time). */
  playAt: number;
  /** The value the next chunk will start from. */
  nextTime: number;
  /** Whether to drop what's already scheduled — the queue grew too far. */
  dropBacklog: boolean;
}

export function planAudioPlayback(
  currentTime: number,
  nextTime: number,
  duration: number,
  maxLead = MAX_AUDIO_LEAD_S
): AudioPlan {
  const dropBacklog = nextTime - currentTime > maxLead;
  const playAt = dropBacklog ? currentTime : Math.max(currentTime, nextTime || currentTime);

  return { playAt, nextTime: playAt + duration, dropBacklog };
}
