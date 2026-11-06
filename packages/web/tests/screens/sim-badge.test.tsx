import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderScreen } from '../helpers/render.js';
import SimBadge, { type StanSim } from '../../src/components/device/SimBadge.js';

/**
 * SIM card information on the list.
 *
 * The question "is there a card in this phone?" comes up in every test with SMS
 * login. The answer must be unambiguous, and the key distinction is: NO CARD (we
 * know there isn't one) versus NO READING (phone offline or without a modem — we
 * know nothing).
 */
const state = (slots: StanSim['slots']): StanSim => ({
  slots,
  hasCard: slots.some((s) => s.present),
});

describe('Oznaczenie kart SIM', () => {
  it('pokazuje operatora, a nie samo „tak"', () => {
    // With several phones holding cards, which network it is matters.
    renderScreen(
      <SimBadge
        sim={state([
          { slot: 1, present: true, state: 'LOADED', operator: 'T-Mobile.pl', type: 'physical' },
          { slot: 2, present: false, state: 'ABSENT', operator: null, type: 'unknown' },
        ])}
      />
    );

    expect(screen.getByText('T-Mobile.pl')).toBeInTheDocument();
    expect(screen.getByText('phys.')).toBeInTheDocument();
  });

  it('odróżnia eSIM od karty fizycznej', () => {
    renderScreen(
      <SimBadge
        sim={state([{ slot: 1, present: true, state: 'LOADED', operator: 'Orange', type: 'esim' }])}
      />
    );

    expect(screen.getByText('eSIM')).toBeInTheDocument();
  });

  it('nie zgaduje typu, gdy Android go nie podał', () => {
    // Android 13 has a different subscription-dump format — then we only know a
    // card is present. Guessing "physical" could send someone after a tray that
    // isn't there.
    renderScreen(
      <SimBadge
        sim={state([{ slot: 1, present: true, state: 'LOADED', operator: 'Play', type: 'unknown' }])}
      />
    );

    expect(screen.getByText('Play')).toBeInTheDocument();
    expect(screen.queryByText('phys.')).not.toBeInTheDocument();
    expect(screen.queryByText('eSIM')).not.toBeInTheDocument();
  });

  it('mówi wprost, że kart nie ma', () => {
    renderScreen(
      <SimBadge
        sim={state([
          { slot: 1, present: false, state: 'ABSENT', operator: null, type: 'unknown' },
          { slot: 2, present: false, state: 'ABSENT', operator: null, type: 'unknown' },
        ])}
      />
    );

    expect(screen.getByText('no SIM')).toBeInTheDocument();
  });

  it('brak odczytu to nie to samo co brak karty', () => {
    // An offline phone has nothing to report; "no SIM" would then be a falsehood on
    // which someone would skip the right phone.
    renderScreen(<SimBadge sim={null} />);

    expect(screen.queryByText('no SIM')).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('wyróżnia kartę czekającą na PIN', () => {
    // It's in the phone, but won't work without being unlocked.
    renderScreen(
      <SimBadge
        sim={state([{ slot: 1, present: true, state: 'PIN_REQUIRED', operator: 'Play', type: 'physical' }])}
      />
    );

    expect(screen.getByText('not ready')).toBeInTheDocument();
  });
});
