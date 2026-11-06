import { useT } from '../../lib/i18n/index.js';

/**
 * SIM cards in the device list.
 *
 * Answers the question asked for every SMS-login test: "does this phone have a
 * card?". Without it you pick a phone, enter, try, and only then keep looking.
 *
 * We show the operator, not just "yes": with several phones that have cards, which
 * network it is still matters. We give the physical/eSIM distinction only when
 * Android knows it — guessing would be worse than saying nothing.
 */

export interface StanSim {
  slots: Array<{
    slot: number;
    present: boolean;
    state: string;
    operator: string | null;
    type: 'physical' | 'esim' | 'unknown';
  }>;
  hasCard: boolean;
}

export default function SimBadge({ sim }: { sim: StanSim | null | undefined }) {
  const t = useT();

  // No reading isn't the same as no card: a phone offline or without a modem has
  // nothing to report, and "no SIM" would then be untrue.
  if (!sim) return <span className="text-xs text-content-faint">—</span>;

  const withCards = sim.slots.filter((s) => s.present);

  if (withCards.length === 0) {
    return <span className="text-xs text-content-faint">{t('devices.simNone')}</span>;
  }

  return (
    <div className="flex flex-col gap-0.5">
      {withCards.map((s) => (
        <span key={s.slot} className="flex items-center gap-1 text-xs whitespace-nowrap">
          <span className="text-content">{s.operator ?? t('devices.simPresent')}</span>
          {s.type !== 'unknown' && (
            <span
              className="text-[10px] px-1 py-0.5 rounded bg-surface-raised text-content-faint"
              title={t(s.type === 'esim' ? 'devices.simEsimHint' : 'devices.simPhysicalHint')}
            >
              {t(s.type === 'esim' ? 'devices.simEsim' : 'devices.simPhysical')}
            </span>
          )}
          {/* A card waiting for a PIN is in the phone but won't work until
              unlocked — a different state from a ready card. */}
          {s.state !== 'LOADED' && s.state !== 'READY' && (
            <span
              className="text-[10px] px-1 py-0.5 rounded bg-warn-surface text-warn-content border border-warn-border"
              title={s.state}
            >
              {t('devices.simNotReady')}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}
