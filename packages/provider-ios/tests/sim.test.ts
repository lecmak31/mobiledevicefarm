import { describe, expect, it } from 'vitest';
import { iosSimSummary } from '../src/sim.js';

describe('iOS SIM state', () => {
  it('distinguishes a confirmed missing SIM from a failed read and an empty eSIM tray', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusNotInserted' })).toEqual({ slots: [], hasCard: false });
    expect(iosSimSummary({ SIMTrayStatus: 'kCTSIMSupportSIMTrayInsertedNoSIM' })).toBeNull();
    expect(iosSimSummary({ SIMStatus: 'Unknown' })).toBeNull();
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusNotReady' })).toBeNull();
  });
  it('shows a PIN-locked SIM without a false ready status', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusPINLocked', CarrierName: 'T-Mobile' }))
      .toMatchObject({ hasCard: true, slots: [{ present: true, state: 'PIN_REQUIRED', operator: 'T-Mobile', type: 'unknown' }] });
  });
  it('keeps separate statuses and an explicit physical/eSIM type; does not publish card identifiers', () => {
    const data = { SIMStatus: 'kCTSIMSupportSIMStatusNotInserted', CarrierBundleInfoArray: [
      { SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierName: 'Orange', IsEmbedded: true, ICCID: 'private' },
      { SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierName: 'Play', IsEmbedded: false, IMSI: 'private' },
    ] };
    const sim = iosSimSummary(data);
    expect(sim).toMatchObject({ hasCard: true, slots: [{ operator: 'Orange', type: 'esim' }, { operator: 'Play', type: 'physical' }] });
    expect(JSON.stringify(sim)).not.toContain('private');
  });
  it('does not show inactive profiles as extra SIMs', () => {
    expect(iosSimSummary({ SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierBundleInfoArray: [
      { CarrierName: 'Operator1' }, { CarrierName: 'Operator2' },
    ] })?.slots).toHaveLength(1);
  });
});
