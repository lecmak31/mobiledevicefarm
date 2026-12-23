import { describe, expect, it, vi } from 'vitest';
import { IosAccessibility } from '../src/accessibility.js';
import type { InfoRunner } from '../src/device-info.js';

describe('VoiceOver via go-ios', () => {
  const env = { ENABLE_GO_IOS_AGENT: 'user' };
  function phone(initial = false) {
    let state = initial;
    const run = vi.fn<InfoRunner>(async (_binary, args) => {
      if (args[1] === 'get') return JSON.stringify({ VoiceOverTouchEnabled: state });
      state = args[1] === 'enable';
      return '';
    });
    return { run, client: new IosAccessibility(env, run) };
  }

  it('reads the actual state from the selected phone, with a process timeout', async () => {
    const { run, client } = phone(true);
    expect(await client.get('IOS1')).toEqual({ voiceOver: true });
    expect(run).toHaveBeenCalledWith('ios', ['voiceover', 'get', '--udid', 'IOS1'], env, 6000);
  });

  it('explicitly enables and disables, verifies the result and leaves a matching state unchanged', async () => {
    const { run, client } = phone();
    expect(await client.set('IOS1', false)).toEqual({ voiceOver: false, changed: false });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await client.set('IOS1', true)).toEqual({ voiceOver: true, changed: true });
    expect(await client.set('IOS1', false)).toEqual({ voiceOver: false, changed: true });
    expect(run.mock.calls.map(c => c[1][1])).toEqual(['get', 'get', 'enable', 'get', 'get', 'disable', 'get']);
  });

  it.each(['{}', '{"VoiceOverTouchEnabled":"false"}', 'not json', 'null'])('does not treat an invalid read as disabled: %s', async output => {
    const run = vi.fn<InfoRunner>().mockResolvedValue(output);
    await expect(new IosAccessibility(env, run).set('IOS1', true)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not report success if the phone did not change the setting', async () => {
    const run = vi.fn<InfoRunner>().mockResolvedValue('{"VoiceOverTouchEnabled":false}');
    await expect(new IosAccessibility(env, run).set('IOS1', true)).rejects.toThrow(/did not confirm/);
  });

  it('serializes changes on one phone and the read after them', async () => {
    const { run, client } = phone();
    const results = await Promise.all([client.set('IOS1', true), client.set('IOS1', false)]);
    expect(results).toEqual([{ voiceOver: true, changed: true }, { voiceOver: false, changed: true }]);
    expect(await client.get('IOS1')).toEqual({ voiceOver: false });
    expect(run.mock.calls.map(c => c[1][1])).toEqual(['get', 'enable', 'get', 'get', 'disable', 'get', 'get']);
  });

  it('a failure does not block the next read or another device', async () => {
    const { run, client } = phone();
    run.mockRejectedValueOnce(new Error('timeout'));
    await expect(client.get('IOS1')).rejects.toThrow('timeout');
    expect(await client.get('IOS1')).toEqual({ voiceOver: false });
    expect(await client.get('IOS2')).toEqual({ voiceOver: false });
  });

  it('many refreshes share one read instead of delaying a change in a queue', async () => {
    const { run, client } = phone();
    await Promise.all(Array.from({ length: 20 }, () => client.get('IOS1')));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not apply a change whose caller already stopped waiting', async () => {
    const { run, client } = phone();
    const controller = new AbortController();
    controller.abort();
    await expect(client.set('IOS1', true, controller.signal)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});
