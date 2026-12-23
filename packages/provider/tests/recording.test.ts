import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fromControlMessage, formatEntry } from '../src/recording/recorder.js';
import {
  startActionRecording,
  recordAction,
  stopActionRecording,
  setTreeSource,
} from '../src/recording/registry.js';

/**
 * Session action log - mapping a control message to an entry.
 *
 * The inputs have the shape of the messages the browser sends to the provider
 * (see `worker.ts:handleInput`): `touch`/`key`/`text`/`scroll` plus farm control,
 * which is NOT a trace of the tester's work.
 */

describe('fromControlMessage', () => {
  it('records a touch as a down/up point with coordinates', () => {
    expect(fromControlMessage({ type: 'touch', action: 'down', x: 0.4212, y: 0.78 })).toEqual({
      type: 'touch',
      action: 'down',
      x: 0.421,
      y: 0.78,
    });
  });

  it('skips "move" - start and end are enough to tell the gesture apart', () => {
    expect(fromControlMessage({ type: 'touch', action: 'move', x: 0.5, y: 0.5 })).toBeNull();
  });

  it('records typed text in full', () => {
    expect(fromControlMessage({ type: 'text', text: 'janek@example.com' })).toEqual({
      type: 'text',
      text: 'janek@example.com',
    });
  });

  it('empty text is not an action', () => {
    expect(fromControlMessage({ type: 'text', text: '' })).toBeNull();
  });

  it('a key carries the code and action, down by default', () => {
    expect(fromControlMessage({ type: 'key', keyCode: 66 })).toEqual({
      type: 'key',
      action: 'down',
      keyCode: 66,
    });
  });

  it('a scroll carries the point and direction', () => {
    expect(fromControlMessage({ type: 'scroll', x: 0.5, y: 0.5, scrollX: 0, scrollY: -1 })).toEqual({
      type: 'scroll',
      x: 0.5,
      y: 0.5,
      scrollX: 0,
      scrollY: -1,
    });
  });

  it('farm control (panels, clipboard, rotation) does not reach the log', () => {
    expect(fromControlMessage({ type: 'expandNotifications' })).toBeNull();
    expect(fromControlMessage({ type: 'setClipboard', text: 'x' })).toBeNull();
    expect(fromControlMessage({ type: 'rotate' })).toBeNull();
    expect(fromControlMessage({ type: 'screenPower', mode: 0 })).toBeNull();
  });

  it('garbage input gives null, not an exception', () => {
    expect(fromControlMessage(null)).toBeNull();
    expect(fromControlMessage(undefined)).toBeNull();
    expect(fromControlMessage({})).toBeNull();
    expect(fromControlMessage('touch')).toBeNull();
  });
});

describe('formatEntry', () => {
  it('one NDJSON line without undefined fields', () => {
    const line = formatEntry({ id: 1, ts: 1725800000123, type: 'touch', action: 'down', x: 0.4, y: 0.7 });
    expect(line.endsWith('\n')).toBe(true);
    const obj = JSON.parse(line);
    // Output keys are English, `time` goes first. The time is local
    // (timezone-dependent) - we check the pattern, then the rest after removing it.
    expect(Object.keys(obj)[0]).toBe('time');
    expect(obj.time).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    delete obj.time;
    expect(obj).toEqual({ id: 1, ts: 1725800000123, type: 'touch', action: 'down', x: 0.4, y: 0.7 });
    // text/keyCode weren't provided - they're absent from the result
    expect('text' in obj).toBe(false);
    expect('keyCode' in obj).toBe(false);
  });

  it('a text entry carries no empty coordinates', () => {
    const obj = JSON.parse(formatEntry({ id: 2, ts: 1, type: 'text', text: 'abc' }));
    expect(obj.time).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    delete obj.time;
    expect(obj).toEqual({ id: 2, ts: 1, type: 'text', text: 'abc' });
    expect('x' in obj).toBe(false);
  });
});

describe('registry (file writing)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdf-actions-'));
    process.env.ARTIFACTS_DIR = dir;
  });

  afterAll(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
    delete process.env.ARTIFACTS_DIR;
  });

  it('writes a log that decompresses, skipping noise', async () => {
    const serial = 'TESTSERIAL1';
    const sessionId = '11111111-1111-4111-8111-111111111111';

    await startActionRecording(serial, sessionId);
    recordAction(serial, { type: 'touch', action: 'down', x: 0.4, y: 0.7 });
    recordAction(serial, { type: 'touch', action: 'move', x: 0.5, y: 0.7 }); // skipped
    recordAction(serial, { type: 'touch', action: 'up', x: 0.5, y: 0.7 });
    recordAction(serial, { type: 'text', text: 'janek' });
    recordAction(serial, { type: 'rotate' }); // skipped
    const result = await stopActionRecording(serial, sessionId);

    expect(result).not.toBeNull();
    expect(result!.eventCount).toBe(3); // down, up, text - move and rotate dropped out

    const raw = gunzipSync(fs.readFileSync(result!.filePath)).toString('utf-8');
    const entries = raw.trim().split('\n').map((l) => JSON.parse(l));
    expect(entries.map((w) => w.type)).toEqual(['touch', 'touch', 'text']);
    expect(entries[2].text).toBe('janek');
    expect(typeof entries[0].ts).toBe('number');
  });

  it('a close with another session id leaves the active recording alone', async () => {
    const serial = 'TESTSERIAL2';
    const sessionId = '22222222-2222-4222-8222-222222222222';

    await startActionRecording(serial, sessionId);
    recordAction(serial, { type: 'text', text: 'a' });

    // A late close for a different session - it should do nothing.
    expect(await stopActionRecording(serial, 'inna-sesja')).toBeNull();

    const result = await stopActionRecording(serial, sessionId);
    expect(result!.eventCount).toBe(1);
  });

  it('appends the hit element name as a separate line with the same id', async () => {
    const serial = 'TESTSERIAL3';
    const sessionId = '33333333-3333-4333-8333-333333333333';
    const tree =
      `<?xml version='1.0'?><hierarchy rotation="0">` +
      `<node class="android.widget.FrameLayout" package="com.app" bounds="[0,0][1000,2000]">` +
      `<node class="android.widget.Button" resource-id="com.app:id/login" text="Zaloguj" clickable="true" bounds="[100,900][900,1100]"/>` +
      `</node></hierarchy>`;

    setTreeSource(async () => tree);
    try {
      await startActionRecording(serial, sessionId);
      // Touch at screen center (0.5, 0.5) → pixel (500, 1000) → the button.
      recordAction(serial, { type: 'touch', action: 'down', x: 0.5, y: 0.5 });
      // Naming runs in the background - we let it finish before closing.
      await new Promise((r) => setTimeout(r, 20));
      const result = await stopActionRecording(serial, sessionId);

      const raw = gunzipSync(fs.readFileSync(result!.filePath)).toString('utf-8');
      const entries = raw.trim().split('\n').map((l) => JSON.parse(l));

      // One action + one name, both with id 1.
      expect(result!.eventCount).toBe(1);
      const action = entries.find((w) => w.type === 'touch');
      const name = entries.find((w) => w.element);
      expect(action.id).toBe(1);
      expect(name.id).toBe(1);
      expect(name.element.resourceId).toBe('com.app:id/login');
      expect(name.element.text).toBe('Zaloguj');
      expect(name.element.name).toBe('Button (login)');
    } finally {
      setTreeSource(null);
    }
  });
});

describe('password field redaction', () => {
  let dir: string;

  const treeWithField = (attrs: string) =>
    `<?xml version='1.0'?><hierarchy rotation="0">` +
    `<node class="android.widget.FrameLayout" package="com.app" bounds="[0,0][1000,2000]">` +
    `<node ${attrs} bounds="[100,900][900,1100]"/>` +
    `</node></hierarchy>`;

  async function run(
    attrs: string | null,
    opts: { redactPassword?: boolean } = { redactPassword: true }
  ): Promise<Record<string, unknown>[]> {
    const serial = 'REDSERIAL' + Math.random().toString(36).slice(2, 6);
    const sessionId = '44444444-4444-4444-8444-' + Date.now().toString().padStart(12, '4').slice(-12);
    setTreeSource(attrs === null ? async () => null : async () => treeWithField(attrs));
    try {
      await startActionRecording(serial, sessionId, opts);
      recordAction(serial, { type: 'touch', action: 'down', x: 0.5, y: 0.5 });
      recordAction(serial, { type: 'touch', action: 'up', x: 0.5, y: 0.5 });
      // The dump runs in the background - we wait for it to set the field latch.
      await new Promise((r) => setTimeout(r, 20));
      recordAction(serial, { type: 'text', text: 'sekret123' });
      const result = await stopActionRecording(serial, sessionId);
      const raw = gunzipSync(fs.readFileSync(result!.filePath)).toString('utf-8');
      return raw.trim().split('\n').map((l) => JSON.parse(l));
    } finally {
      setTreeSource(null);
    }
  }

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdf-red-'));
    process.env.ARTIFACTS_DIR = dir;
  });
  afterAll(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
    delete process.env.ARTIFACTS_DIR;
  });

  it('hides text typed into a password field', async () => {
    const entries = await run(
      'class="android.widget.EditText" resource-id="com.app:id/pin" password="true"'
    );
    const text = entries.find((w) => w.type === 'text')!;
    expect(text.hidden).toBe(true);
    expect('text' in text).toBe(false);
  });

  it('records text in the clear from a confirmed plain field', async () => {
    const entries = await run(
      'class="android.widget.EditText" resource-id="com.app:id/email"'
    );
    const text = entries.find((w) => w.type === 'text')!;
    expect(text.text).toBe('sekret123');
    expect('hidden' in text).toBe(false);
  });

  it('fail-safe: hides text when the field was not confirmed as plain', async () => {
    // Touch on a button (not a field) → the latch stays "nieznane" → we hide.
    const entries = await run(
      'class="android.widget.Button" resource-id="com.app:id/ok" text="OK" clickable="true"'
    );
    const text = entries.find((w) => w.type === 'text')!;
    expect(text.hidden).toBe(true);
  });

  it('fail-safe: hides text when the tree dump did not return', async () => {
    const entries = await run(null);
    const text = entries.find((w) => w.type === 'text')!;
    expect(text.hidden).toBe(true);
  });

  it('with redaction off records password field text in the clear (test farm)', async () => {
    const entries = await run(
      'class="android.widget.EditText" resource-id="com.app:id/pin" password="true"',
      { redactPassword: false }
    );
    const text = entries.find((w) => w.type === 'text')!;
    expect(text.text).toBe('sekret123');
    expect('hidden' in text).toBe(false);
  });
});
