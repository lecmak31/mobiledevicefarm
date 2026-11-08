import { describe, it, expect, vi, afterEach } from 'vitest';
import { treeRefreshDue, TREE_IDLE_MS, setTreeSource, startRecording, stopRecording, recordAction, noteInput, readActionLog } from '../src/recording.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('Dziennik akcji iOS nie blokuje gestów', () => {
  it('drzewo pobiera się dopiero po przerwie w gestach i tylko gdy ekran mógł się zmienić', () => {
    const t = 100_000;
    expect(treeRefreshDue(t, t - 200, 0, false)).toBe(false);                 // gest przed chwilą
    expect(treeRefreshDue(t, t - TREE_IDLE_MS, 0, false)).toBe(true);         // cisza → pobierz
    expect(treeRefreshDue(t, t - TREE_IDLE_MS, t - 100, false)).toBe(false);  // drzewo już po ostatnim geście
    expect(treeRefreshDue(t, t - TREE_IDLE_MS, 0, true)).toBe(false);         // pobieranie trwa
  });

  afterEach(() => { vi.useRealTimers(); });

  it('domyślnie dziennik w ogóle nie odpytuje WDA o drzewo (bywa > 30 s)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
    delete process.env.IOS_ACTION_LABELS;
    process.env.ARTIFACTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdf-rec-'));
    let calls = 0;
    setTreeSource(async () => { calls++; return null; });
    const sid = '123e4567-e89b-12d3-a456-426614174001';
    startRecording('U', sid, true);
    vi.advanceTimersByTime(10_000);
    recordAction('U', { type: 'tap', x: 1, y: 1, width: 400, height: 800 });
    recordAction('U', { type: 'text', text: 'tajne' });
    await stopRecording('U', sid);
    expect(calls).toBe(0);
    const log = readActionLog(sid)!.toString();
    expect(log).toContain('"hidden":true');
    expect(log).not.toContain('tajne');
  });

  it('z IOS_ACTION_LABELS=1 tapnięcie nie odpytuje WDA, a nazwę bierze z drzewa sprzed dotknięcia', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
    process.env.IOS_ACTION_LABELS = '1';
    process.env.ARTIFACTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mdf-rec-'));
    let calls = 0;
    setTreeSource(async () => {
      calls++;
      return { type: 'XCUIElementTypeApplication', rect: { x: 0, y: 0, width: 400, height: 800 },
        children: [{ type: 'XCUIElementTypeButton', label: 'Zaloguj', rect: { x: 100, y: 100, width: 100, height: 50 } }] };
    });
    const sid = '123e4567-e89b-12d3-a456-426614174000';
    startRecording('U', sid, false);
    vi.advanceTimersByTime(TREE_IDLE_MS + 600);   // cisza po starcie → jedno pobranie drzewa
    await Promise.resolve(); await Promise.resolve();
    expect(calls).toBe(1);

    noteInput('U');
    recordAction('U', { type: 'tap', x: 150, y: 120, width: 400, height: 800 });
    await Promise.resolve();
    expect(calls).toBe(1);                         // gest nie wywołał /source

    const result = await stopRecording('U', sid);
    const log = readActionLog(sid)!.toString();
    expect(result).toBeTruthy();
    expect(log).toContain('"name":"Zaloguj"');
    delete process.env.IOS_ACTION_LABELS;
  });
});
