import { describe, expect, it } from 'vitest';
import { iosSimSummary } from '../src/sim.js';

describe('Stan SIM iOS', () => {
  it('odróżnia potwierdzony brak SIM od braku odczytu i pustej tacki eSIM', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusNotInserted' })).toEqual({ slots: [], hasCard: false });
    expect(iosSimSummary({ SIMTrayStatus: 'kCTSIMSupportSIMTrayInsertedNoSIM' })).toBeNull();
    expect(iosSimSummary({ SIMStatus: 'Unknown' })).toBeNull();
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusNotReady' })).toBeNull();
  });
  it('pokazuje SIM zablokowaną PIN-em bez fałszywego statusu gotowości', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusPINLocked', CarrierName: 'T-Mobile' }))
      .toMatchObject({ hasCard: true, slots: [{ present: true, state: 'PIN_REQUIRED', operator: 'T-Mobile', type: 'unknown' }] });
  });
  it('zachowuje osobne statusy i jawny typ fizyczna/eSIM; nie publikuje identyfikatorów kart', () => {
    const data = { SIMStatus: 'kCTSIMSupportSIMStatusNotInserted', CarrierBundleInfoArray: [
      { SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierName: 'Orange', IsEmbedded: true, ICCID: 'private' },
      { SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierName: 'Play', IsEmbedded: false, IMSI: 'private' },
    ] };
    const sim = iosSimSummary(data);
    expect(sim).toMatchObject({ hasCard: true, slots: [{ operator: 'Orange', type: 'esim' }, { operator: 'Play', type: 'physical' }] });
    expect(JSON.stringify(sim)).not.toContain('private');
  });
  it('nie pokazuje nieaktywnych profili jako dodatkowych SIM', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierBundleInfoArray: [
      { CarrierName: 'Operator1' }, { CarrierName: 'Operator2' },
    ] })?.slots).toHaveLength(1);
  });
});
