import { describe, it, expect } from 'vitest';
import { keyActions } from '../src/wda-keys.js';

describe('Klawisze dla WDA', () => {
  it('VO+→: Control i Option wciśnięte wokół strzałki, puszczone w odwrotnej kolejności', () => {
    expect(keyActions('right', ['ctrl', 'alt'])).toEqual([
      { type: 'keyDown', value: '' }, { type: 'keyDown', value: '' },
      { type: 'keyDown', value: '' }, { type: 'keyUp', value: '' },
      { type: 'keyUp', value: '' }, { type: 'keyUp', value: '' },
    ]);
  });
  it('bez modyfikatorów jak dotąd; nieznane modyfikatory są pomijane', () => {
    expect(keyActions('enter')).toEqual([{ type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }]);
    expect(keyActions('h', ['cmd', 'ctrl', 'ctrl'])).toEqual([
      { type: 'keyDown', value: '' }, { type: 'keyDown', value: 'h' }, { type: 'keyUp', value: 'h' }, { type: 'keyUp', value: '' },
    ]);
  });
});
