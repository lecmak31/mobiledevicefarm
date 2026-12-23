import { describe, it, expect, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';
import Announcement from '../../src/components/layout/Announcement.js';

/**
 * Farm announcement.
 *
 * Planned work and outages. The same bar before and after login, because both
 * sides need the same message: one to avoid trying to log in to a farm under
 * maintenance, the other to save their work in time.
 */

const INFO = (
  message: { text: string; level: 'info' | 'warning' | 'critical' } | null
) => ({ version: '0.2.0', commit: 'abc1234', builtAt: null, announcement: message });

describe('Farm announcement', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('takes no space when there is nothing to say', () => {
    const { container } = renderScreen(<Announcement info={INFO(null)} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the content and lets it be dismissed', async () => {
    renderScreen(<Announcement info={INFO({ text: 'Sobota: przegląd', level: 'info' })} />);
    expect(screen.getByText('Sobota: przegląd')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /dismiss|zamknij/i }));
    expect(screen.queryByText('Sobota: przegląd')).not.toBeInTheDocument();
  });

  it('an outage cannot be dismissed', () => {
    // An outage in ten minutes shouldn't be dismissable with a single click and
    // then forgotten.
    renderScreen(<Announcement info={INFO({ text: 'Farma niedostępna', level: 'critical' })} />);
    expect(screen.getByText('Farma niedostępna')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dismiss|zamknij/i })).not.toBeInTheDocument();
  });

  it('a dismissed announcement does not return in the same session', async () => {
    const content = { text: 'Sobota: przegląd', level: 'info' as const };
    const first = renderScreen(<Announcement info={INFO(content)} />);
    await userEvent.click(screen.getByRole('button', { name: /dismiss|zamknij/i }));
    first.unmount();

    renderScreen(<Announcement info={INFO(content)} />);
    expect(screen.queryByText('Sobota: przegląd')).not.toBeInTheDocument();
  });

  it('dismissal survives a refresh even though the content arrives late', async () => {
    // The announcement comes from the network, so it's absent on first render. The
    // initial state computed at that moment always came out "not dismissed" and the
    // bar returned after every page refresh — verified live.
    const content = { text: 'Sobota: przegląd', level: 'info' as const };
    const first = renderScreen(<Announcement info={INFO(content)} />);
    await userEvent.click(screen.getByRole('button', { name: /dismiss|zamknij/i }));
    first.unmount();

    const second = renderScreen(<Announcement info={null} />);
    second.rerender(<Announcement info={INFO(content)} />);
    expect(screen.queryByText('Sobota: przegląd')).not.toBeInTheDocument();
  });

  it('changed content appears despite an earlier dismissal', async () => {
    const first = renderScreen(
      <Announcement info={INFO({ text: 'Sobota: przegląd', level: 'info' })} />
    );
    await userEvent.click(screen.getByRole('button', { name: /dismiss|zamknij/i }));
    first.unmount();

    // A different message, so dismissing the previous one doesn't apply — otherwise
    // a cancelled outage would be lost for everyone who dismissed the announcement.
    renderScreen(<Announcement info={INFO({ text: 'Przegląd odwołany', level: 'info' })} />);
    expect(screen.getByText('Przegląd odwołany')).toBeInTheDocument();
  });

  it.each([
    ['info', /bg-info-surface/],
    ['warning', /bg-warn-surface/],
    ['critical', /bg-danger-surface/],
  ] as const)('level %s has its own color (announcement.level)', (level, color) => {
    renderScreen(<Announcement info={INFO({ text: `Treść ${level}`, level })} />);
    expect(screen.getByRole('status').className).toMatch(color);
  });

  it('on the login screen it is a card, below the header - a full-width bar', () => {
    const card = renderScreen(<Announcement info={INFO({ text: 'Karta', level: 'info' })} variant="karta" />);
    expect(screen.getByRole('status').className).toMatch(/rounded-lg/);
    card.unmount();
    renderScreen(<Announcement info={INFO({ text: 'Pasek', level: 'info' })} />);
    expect(screen.getByRole('status').className).toMatch(/border-x-0/);
  });

  it('keeps line breaks from the settings', () => {
    renderScreen(<Announcement info={INFO({ text: 'Linia 1\nLinia 2', level: 'warning' })} />);
    expect(screen.getByText(/Linia 1/).className).toMatch(/whitespace-pre-line/);
  });
});
