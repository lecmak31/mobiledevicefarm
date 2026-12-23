import { describe, it, expect, expectTypeOf } from 'vitest';
import type { Device as AdbKitDevice } from '@devicefarmer/adbkit';
import { __testing } from '../src/tracker.js';

const { toTracked } = __testing;

/**
 * Mapping adbkit events to the device serial.
 *
 * Regression test for a bug found when plugging in a SECOND phone: the tracker
 * event handlers read `device.serial`, but adbkit sends `{ id, type }`. The
 * serial came out `undefined`, so hot-plugging a device created a worker for a
 * nonexistent device (`adb: error: device 'undefined' not found`), took a port,
 * and never started the stream.
 *
 * The bug survived half a year, because the startup scan - the only path anyone
 * ran - alone read `device.id`. With a single phone plugged in before the
 * provider started, everything worked.
 */
describe('toTracked - mapping adbkit events', () => {
  it('reads the serial from the id field', () => {
    expect(toTracked({ id: 'RZCW82JZ5EK', type: 'device' })).toEqual({
      serial: 'RZCW82JZ5EK',
      type: 'device',
    });
  });

  it('keeps the serial for every device state', () => {
    // States in which adbkit can report a device. Each reaches the event
    // handlers, so each must carry a correct serial.
    const states: AdbKitDevice['type'][] = [
      'device',
      'emulator',
      'offline',
      'unauthorized',
      'unknown',
    ];

    for (const type of states) {
      const tracked = toTracked({ id: 'RFCR90SP7BD', type });
      expect(tracked.serial).toBe('RFCR90SP7BD');
      expect(tracked.type).toBe(type);
    }
  });

  it('the adbkit type has no serial field', () => {
    // The real safeguard: if someone returned to device.serial, the typecheck
    // refuses - and this test explains why.
    expectTypeOf<AdbKitDevice>().toHaveProperty('id');
    expectTypeOf<AdbKitDevice>().not.toHaveProperty('serial');
  });
});
