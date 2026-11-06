import { describe, it, expect } from 'vitest';
import { buildSimState, activeSubscriptionSlots } from '../src/android/sim.js';

/**
 * Reading SIM cards.
 *
 * The inputs come from real farm phones: Galaxy A34 (Android 16, one T-Mobile
 * card in slot 1) and Galaxy A32 (Android 13, no cards). The `dumpsys isub`
 * format differs between Android versions, so `getprop` is the baseline and the
 * dump only adds the physical/eSIM distinction.
 */
describe('Stan kart SIM', () => {
  const dumpA16 = `
Active subscriptions:
  [SubscriptionInfoInternal: id=2 iccId=894802222[****] simSlotIndex=0 portIndex=0 isEmbedded=0 isRemovableEmbedded=0 carrierId=7 displayName=T-Mobile.pl
All subscriptions:
  [SubscriptionInfoInternal: id=1 iccId=894806105[****] simSlotIndex=-1 portIndex=-1 isEmbedded=0 isRemovableEmbedded=0 carrierId=1662 displayName=Play
`;

  it('rozpoznaje kartę fizyczną w pierwszym slocie', () => {
    const state = buildSimState('LOADED,ABSENT', 'T-Mobile.pl,', dumpA16);

    expect(state.hasCard).toBe(true);
    expect(state.slots).toHaveLength(2);
    expect(state.slots[0]).toMatchObject({
      slot: 1,
      present: true,
      operator: 'T-Mobile.pl',
      type: 'physical',
    });
    expect(state.slots[1]).toMatchObject({ slot: 2, present: false, operator: null });
  });

  it('telefon bez kart mówi to wprost', () => {
    // Real read from the A32: two slots, both empty, operator empty.
    const state = buildSimState('ABSENT,ABSENT', ',');

    expect(state.hasCard).toBe(false);
    expect(state.slots.every((s) => !s.present)).toBe(true);
  });

  it('rozpoznaje eSIM po fladze isEmbedded', () => {
    const capture =
      '  [SubscriptionInfoInternal: id=5 simSlotIndex=1 isEmbedded=1 displayName=Orange';
    const state = buildSimState('ABSENT,LOADED', ',Orange', capture);

    expect(state.slots[1]).toMatchObject({ slot: 2, present: true, type: 'esim' });
  });

  it('bez zrzutu subskrypcji nie zgaduje typu karty', () => {
    // Android 13 has a different dump format. "There's a card, type unknown" is
    // still an answer to the question people ask — guessing would be worse.
    const state = buildSimState('LOADED', 'Play');

    expect(state.slots[0]).toMatchObject({ present: true, operator: 'Play', type: 'unknown' });
    expect(state.hasCard).toBe(true);
  });

  it('karta zablokowana PIN-em to nadal karta w telefonie', () => {
    // For someone picking a phone, what matters is whether there's something to unlock.
    const state = buildSimState('PIN_REQUIRED,ABSENT', 'Play,');

    expect(state.hasCard).toBe(true);
    expect(state.slots[0].state).toBe('PIN_REQUIRED');
  });

  it('pomija sloty spoza zrzutu, gdy subskrypcja nie ma przypisanego slotu', () => {
    // `simSlotIndex=-1` is a card the phone knows but inactive — it can't pose
    // as a card inserted into a slot.
    const capture = '  [SubscriptionInfoInternal: id=1 simSlotIndex=-1 isEmbedded=1 displayName=Play';
    const state = buildSimState('ABSENT,ABSENT', ',', capture);

    expect(state.hasCard).toBe(false);
  });
});

/**
 * An empty eSIM versus a card still loading.
 *
 * Both look identical in `gsm.sim.state` — `NOT_READY` — but mean different
 * things. Data taken from farm dumps: a Pixel 10 with an empty eUICC and a
 * Galaxy A55 with a Play card in the tray.
 */
const DUMP_PIXEL = `
SubscriptionManagerService:
Active modem count=2

mSimState[0]=ABSENT
mSimState[1]=NOT_READY

Active subscriptions:

All subscriptions:
  [SubscriptionInfoInternal: id=1 iccId=899019803[****] simSlotIndex=-1 portIndex=-1 isEmbedded=1 carrierId=2597 displayName=Skylo profileClass=2 getOnlyNonTerrestrialNetwork=1]

Embedded subscriptions: [1]
`;

const DUMP_A55 = `
SubscriptionManagerService:

Active subscriptions:
  [SubscriptionInfoInternal: id=2 iccId=894806105[****] simSlotIndex=0 portIndex=0 isEmbedded=0 carrierId=1662 displayName=Play]

All subscriptions:
  [SubscriptionInfoInternal: id=1 iccId=890000000[****] simSlotIndex=-1 portIndex=-1 isEmbedded=1 carrierId=-1 displayName=]
  [SubscriptionInfoInternal: id=2 iccId=894806105[****] simSlotIndex=0 portIndex=0 isEmbedded=0 carrierId=1662 displayName=Play]
`;

describe('Pusty eSIM nie jest kartą', () => {
  it('Pixel z pustym eUICC-em nie zgłasza karty', () => {
    // The eSIM slot sits at NOT_READY permanently: the hardware is there, the
    // profile isn't. The only profile on the phone is factory Skylo satellite
    // connectivity, outside the slots and no good for SMS.
    const state = buildSimState('ABSENT,NOT_READY', ',', DUMP_PIXEL);
    expect(state.hasCard).toBe(false);
    expect(state.slots[1].present).toBe(false);
    // The raw state stays — someone may want to know exactly what the phone reports.
    expect(state.slots[1].state).toBe('NOT_READY');
  });

  it('karta, która się jeszcze ładuje, dalej jest kartą', () => {
    // The same state, but with an active subscription in this slot — i.e. the
    // phone already knows whose card it is.
    const capture = DUMP_A55.replace('simSlotIndex=0 portIndex=0', 'simSlotIndex=1 portIndex=0');
    const state = buildSimState('ABSENT,NOT_READY', ',Play', capture);
    expect(state.slots[1].present).toBe(true);
    expect(state.hasCard).toBe(true);
  });

  it('karta fizyczna czyta się tak samo jak wcześniej', () => {
    const state = buildSimState('LOADED,ABSENT', 'Play,', DUMP_A55);
    expect(state.hasCard).toBe(true);
    expect(state.slots[0]).toMatchObject({ present: true, operator: 'Play', type: 'physical' });
    expect(state.slots[1].present).toBe(false);
  });
});

describe('Sloty z aktywną subskrypcją', () => {
  it('bierze tylko sekcję aktywnych, nie całą listę', () => {
    // The Pixel's Skylo sits in "All subscriptions" with simSlotIndex=-1 —
    // taking the whole list would count the satellite profile as a card in a slot.
    expect(activeSubscriptionSlots(DUMP_PIXEL).size).toBe(0);
    expect([...activeSubscriptionSlots(DUMP_A55)]).toEqual([1]);
  });

  it('brak zrzutu znaczy brak potwierdzenia, a nie potwierdzenie', () => {
    expect(activeSubscriptionSlots('').size).toBe(0);
  });
});
