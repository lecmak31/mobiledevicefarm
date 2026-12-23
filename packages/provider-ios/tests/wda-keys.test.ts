import { describe, it, expect } from 'vitest';
import { keyActions } from '../src/wda-keys.js';

describe('WDA keys', () => {
  it('VO+→: Control and Option pressed around the arrow, released in reverse order', () => {
    expect(keyActions('right', ['ctrl', 'alt'])).toEqual([
      { type: 'keyDown', value: '' }, { type: 'keyDown', value: '' },
      { type: 'keyDown', value: '' }, { type: 'keyUp', value: '' },
      { type: 'keyUp', value: '' }, { type: 'keyUp', value: '' },
    ]);
  });
  it('without modifiers behaves as before; unknown modifiers are skipped', () => {
    expect(keyActions('enter')).toEqual([{ type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }]);
    expect(keyActions('h', ['cmd', 'ctrl', 'ctrl'])).toEqual([
      { type: 'keyDown', value: '' }, { type: 'keyDown', value: 'h' }, { type: 'keyUp', value: 'h' }, { type: 'keyUp', value: '' },
    ]);
  });
});
