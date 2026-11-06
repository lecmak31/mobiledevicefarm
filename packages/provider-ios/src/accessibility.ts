import { runInfoCommand, type InfoRunner } from './device-info.js';

export interface IosAccessibilityState { voiceOver: boolean }

/** State must come from the phone: no response does not mean it is disabled. */
export class IosAccessibility {
  private pending = new Map<string, Promise<IosAccessibilityState>>();

  constructor(private env: NodeJS.ProcessEnv, private run: InfoRunner = runInfoCommand) {}

  private async read(serial: string): Promise<IosAccessibilityState> {
    const data = JSON.parse(await this.run('ios', ['voiceover', 'get', '--udid', serial], this.env, 6000));
    if (typeof data?.VoiceOverTouchEnabled !== 'boolean') throw new Error('No VoiceOver state in the phone response');
    return { voiceOver: data.VoiceOverTouchEnabled };
  }

  private serially<T extends IosAccessibilityState>(serial: string, action: () => Promise<T>): Promise<T> {
    // Concurrent changes must not run their commands in reverse order.
    const next = (this.pending.get(serial) ?? Promise.resolve()).catch(() => undefined).then(action);
    this.pending.set(serial, next);
    void next.finally(() => {
      if (this.pending.get(serial) === next) this.pending.delete(serial);
    }).catch(() => undefined);
    return next;
  }

  get(serial: string): Promise<IosAccessibilityState> {
    // Refreshes share the in-flight read or change confirmation, instead of
    // queueing processes that would delay restoration on release.
    return this.pending.get(serial) ?? this.serially(serial, () => this.read(serial));
  }

  set(serial: string, voiceOver: boolean, signal?: AbortSignal): Promise<IosAccessibilityState & { changed: boolean }> {
    return this.serially(serial, async () => {
      signal?.throwIfAborted();
      const before = await this.read(serial);
      if (before.voiceOver === voiceOver) return { ...before, changed: false };
      signal?.throwIfAborted();
      // Explicit state instead of a toggle: retrying after a lost response is safe.
      await this.run('ios', ['voiceover', voiceOver ? 'enable' : 'disable', '--udid', serial], this.env, 6000);
      const after = await this.read(serial);
      if (after.voiceOver !== voiceOver) throw new Error('Phone did not confirm the VoiceOver change');
      return { ...after, changed: true };
    });
  }
}
