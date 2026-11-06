import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const launch = promisify(execFile);

/**
 * SIM cards in the phone.
 *
 * The device list was missing the answer to the question asked on every
 * SMS-login test: "does this phone even have a card?". Without it you pick a
 * phone, open it, try, and only then find you have to keep looking.
 *
 * We draw signals from two sources, because neither is enough on its own:
 *
 * - `getprop gsm.sim.*` works on every Android and tells whether a slot holds
 *   something and which operator it is. That's the baseline.
 * - `dumpsys isub` adds the physical/eSIM distinction (`isEmbedded`), but the
 *   format changes between Android versions (13: `SubscriptionController`,
 *   16: `SubscriptionManagerService`), so we treat it as an extra. When parsing
 *   fails, we're left with "there's a card, type unknown" — still an answer to
 *   the question people ask.
 *
 * We deliberately do NOT collect the phone number or ICCID. Android masks them
 * in this dump anyway, and the farm has no reason to know them.
 */

export type CardType = 'physical' | 'esim' | 'unknown';

export interface SimSlot {
  /** Slot number, counted from 1 — as the trays are labeled on phones. */
  slot: number;
  /** Whether the slot holds a card ready for use. */
  present: boolean;
  /** Raw state from Android: LOADED, ABSENT, PIN_REQUIRED, NOT_READY… */
  state: string;
  operator: string | null;
  type: CardType;
}

export interface SimState {
  slots: SimSlot[];
  /** Whether any slot has a card — for quick filtering in the list. */
  hasCard: boolean;
}

/** States in which a card is in the slot, though not necessarily ready. */
const STATES_WITH_CARD = new Set([
  'LOADED',
  'READY',
  'IMSI',
  'PIN_REQUIRED',
  'PUK_REQUIRED',
  'NETWORK_LOCKED',
  'PERM_DISABLED',
  'CARD_RESTRICTED',
]);

/**
 * `NOT_READY` alone doesn't mean a card.
 *
 * For a physical card it's a transient state right after boot that turns into
 * `LOADED` after a moment. But a Pixel with an empty eUICC reports it
 * PERMANENTLY on the eSIM slot: the hardware is there, the profile isn't.
 * Measured on both farm Pixels — `gsm.sim.state=ABSENT,NOT_READY` with zero
 * active subscriptions, and the only profile on the phone is factory Skylo
 * satellite connectivity, `profileClass=2` and `simSlotIndex=-1`, i.e. outside
 * the slots and no good for calls or SMS.
 *
 * The SIM column answers "will an SMS arrive here", so we count `NOT_READY` as a
 * card only when the slot has an active subscription. A physical card gets one
 * within a dozen seconds of boot; an empty eUICC never will. The cost: for that
 * moment after boot a phone with a real card shows "none" — briefly and
 * self-correcting, unlike the Pixel, which lied forever.
 */
const UNCERTAIN_STATE = 'NOT_READY';

/**
 * Slot numbers (counted from 1) with an active subscription.
 *
 * We take only the "Active subscriptions" section, not the whole list: the
 * phone also remembers inactive profiles and ones with `simSlotIndex=-1`, which
 * say nothing about what's in the slot right now.
 */
export function activeSubscriptionSlots(isubDump: string): Set<number> {
  const slots = new Set<number>();
  let inSection = false;

  for (const row of isubDump.split('\n')) {
    if (/^\s*Active subscriptions:\s*$/.test(row)) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    // The next header ends the section — entries are indented, headers aren't.
    if (/^\S.*:\s*$/.test(row)) break;

    const slot = row.match(/simSlotIndex=(-?\d+)/);
    if (slot) {
      const index = parseInt(slot[1], 10);
      if (index >= 0) slots.add(index + 1);
    }
  }

  return slots;
}

/**
 * Builds the card state from the read properties and (optionally) the
 * subscription dump.
 *
 * Split out from the read so it can be checked against real phone data without
 * attaching a phone to the tests.
 */
export function buildSimState(
  statesProp: string,
  operatorsProp: string,
  isubDump = ''
): SimState {
  const states = statesProp
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length > 0);

  const operators = operatorsProp.split(',').map((s) => s.trim());

  // `isEmbedded` from active subscriptions: slot → is-eSIM map. The slot in the
  // dump is counted from zero, so we shift by one to the tray numbering.
  const builtin = new Map<number, boolean>();
  for (const row of isubDump.split('\n')) {
    const slot = row.match(/simSlotIndex=(-?\d+)/);
    const embedded = row.match(/isEmbedded=(\d)/);
    if (slot && embedded) {
      const index = parseInt(slot[1], 10);
      if (index >= 0) builtin.set(index + 1, embedded[1] === '1');
    }
  }

  const active = activeSubscriptionSlots(isubDump);

  const slots: SimSlot[] = states.map((state, i) => {
    const present =
      STATES_WITH_CARD.has(state) || (state === UNCERTAIN_STATE && active.has(i + 1));
    const operator = operators[i]?.length ? operators[i] : null;
    const embedded = builtin.get(i + 1);

    return {
      slot: i + 1,
      present,
      state: state,
      operator,
      type: !present
        ? 'unknown'
        : embedded === undefined
          ? 'unknown'
          : embedded
            ? 'esim'
            : 'physical',
    };
  });

  return { slots, hasCard: slots.some((s) => s.present) };
}

async function getprop(serial: string, name: string): Promise<string> {
  try {
    const { stdout } = await launch('adb', ['-s', serial, 'shell', 'getprop', name], {
      timeout: 5000,
    });
    return stdout.trim();
  } catch {
    return '';
  }
}

export async function collectSim(serial: string): Promise<SimState | null> {
  const [states, operators] = await Promise.all([
    getprop(serial, 'gsm.sim.state'),
    getprop(serial, 'gsm.sim.operator.alpha'),
  ]);

  // A phone with no modem (tablet, emulator) has nothing to report — better no
  // information than an empty row posing as an answer.
  if (!states) return null;

  let capture = '';
  try {
    const { stdout } = await launch('adb', ['-s', serial, 'shell', 'dumpsys', 'isub'], {
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
    });
    capture = stdout;
  } catch {
    // An extra, not the baseline — without it we're left with "there's a card, type unknown".
  }

  return buildSimState(states, operators, capture);
}
