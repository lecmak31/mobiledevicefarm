import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const listMock = vi.fn();
const actionsMock = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  auditApi: {
    list: (p?: unknown) => listMock(p),
    actions: () => actionsMock(),
  },
}));

const { default: AuditLog } = await import('../../src/pages/AuditLog.js');

const ENTRY = {
  id: 10,
  timestamp: new Date('2026-09-05T10:00:00Z').toISOString(),
  userEmail: 'anna@example.com',
  action: 'device.shell',
  resourceType: 'device',
  resourceId: 'SERIAL1',
  details: { command: 'pm list packages', sessionId: 'sesja-1' },
  ipAddress: '10.0.0.5',
};

/**
 * Usage log screen.
 *
 * Events had been recorded for a long time; this screen is the first place they
 * can be read. It should answer "who", "on what", "did what".
 */
describe('Ekran dziennika użycia', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ entries: [ENTRY], nextBefore: null });
    actionsMock.mockReset().mockResolvedValue({ actions: ['device.shell', 'user.login'] });
  });

  it('pokazuje zdarzenie z osobą, urządzeniem i szczegółem', async () => {
    renderScreen(<AuditLog />);

    expect(await screen.findByText('anna@example.com')).toBeInTheDocument();
    // The event has a human label (the raw key sits in the tooltip); it appears
    // both in the row and in the filter list — take any occurrence.
    expect(screen.getAllByText('Shell command').length).toBeGreaterThan(0);
    expect(screen.getByText('SERIAL1')).toBeInTheDocument();
    expect(screen.getByText(/pm list packages/)).toBeInTheDocument();
  });

  it('nie pokazuje identyfikatora sesji w szczegółach', async () => {
    // A technical identifier: it takes half the row and tells the reader nothing.
    // It's for correlating events, not for reading.
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');
    expect(screen.queryByText(/sesja-1/)).not.toBeInTheDocument();
  });

  it('wypisuje zagnieżdżone szczegóły, a nie „[object Object]"', async () => {
    // The cleanup report is an object; turned into a contentless string it says
    // nothing about what happened.
    listMock.mockResolvedValue({
      entries: [{ ...ENTRY, action: 'device.control.release', details: { cleanup: { uninstalled: ['com.x'] } } }],
      nextBefore: null,
    });
    renderScreen(<AuditLog />);

    expect(await screen.findByText(/com\.x/)).toBeInTheDocument();
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
  });

  it('filtruje po osobie', async () => {
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');

    await userEvent.type(screen.getByLabelText(/osoba|person/i), 'anna@example.com');
    await userEvent.click(screen.getByRole('button', { name: /szukaj|search/i }));

    await waitFor(() => {
      const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
      expect(last.email).toBe('anna@example.com');
    });
  });

  it('nie wysyła pustych filtrów', async () => {
    // An empty field means "no filter", not "empty string" — otherwise filtering
    // by address would cut everything.
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');

    await userEvent.click(screen.getByRole('button', { name: /szukaj|search/i }));
    const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
    // `kind` controls the layer (semantic vs raw routes) and is always sent — but
    // apart from it no empty filter may be attached.
    expect(last.kind).toBe('semantic');
    expect(Object.keys(last).filter((k) => k !== 'kind')).toHaveLength(0);
  });

  it('doczytuje starsze zdarzenia po identyfikatorze', async () => {
    // The log grows while you browse; paging by page number would duplicate and
    // drop entries.
    listMock.mockResolvedValueOnce({ entries: [ENTRY], nextBefore: 10 });
    renderScreen(<AuditLog />);

    await userEvent.click(await screen.findByRole('button', { name: /starsze|older/i }));

    await waitFor(() => {
      const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
      expect(last.before).toBe('10');
    });
  });

  it('mówi wprost, gdy nic nie pasuje', async () => {
    listMock.mockResolvedValue({ entries: [], nextBefore: null });
    renderScreen(<AuditLog />);
    expect(await screen.findByText(/brak zdarzeń|no events/i)).toBeInTheDocument();
  });

  it('oznacza zdarzenia systemowe jako „System" i czyta stan połączenia', async () => {
    // An entry with no person isn't "missing data" but a farm action — and the
    // connection state should be a sentence, not "to: offline, from: device".
    listMock.mockResolvedValue({
      entries: [
        {
          ...ENTRY,
          id: 20,
          userEmail: null,
          action: 'device.connection',
          details: { from: 'device', to: 'offline' },
        },
      ],
      nextBefore: null,
    });
    renderScreen(<AuditLog />);
    expect(await screen.findByText('System')).toBeInTheDocument();
    expect(screen.getByText(/ready → offline/)).toBeInTheDocument();
  });

  it('domyślnie prosi o warstwę semantyczną, a przełącznik odsłania techniczne', async () => {
    // Raw HTTP routes are almost always a duplicate of a semantic event — hidden by
    // default, `kind=all` restores the full set.
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');
    expect(listMock.mock.calls[0][0].kind).toBe('semantic');

    await userEvent.click(screen.getByLabelText(/technical|techniczne/i));
    await waitFor(() => {
      const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
      expect(last.kind).toBe('all');
    });
  });

  it('zwija powtórzone zdarzenia w jeden wiersz z licznikiem', async () => {
    // Several clipboard reads in a row would drown the important events — we collapse them.
    const repeated = [1, 2, 3, 4].map((n) => ({
      ...ENTRY,
      id: n,
      action: 'device.clipboard.read',
      details: {},
    }));
    listMock.mockResolvedValue({ entries: repeated, nextBefore: null });
    renderScreen(<AuditLog />);

    expect(await screen.findByText('×4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /entries|wpisów/i })).toBeInTheDocument();
  });

  it('pokazuje nazwę logowania w kolumnie Kto, a e-mail chowa w tooltipie', async () => {
    // An auditor recognizes a person by login (e.g. `xnuck`), not by address.
    listMock.mockResolvedValue({
      entries: [{ ...ENTRY, userName: 'xnuck' }],
      nextBefore: null,
    });
    renderScreen(<AuditLog />);
    const who = await screen.findByText('xnuck');
    expect(who).toHaveAttribute('title', 'anna@example.com');
    // The address is not the row's main text.
    expect(screen.queryByText('anna@example.com')).not.toBeInTheDocument();
  });

  it('pokazuje nazwę urządzenia obok seriala', async () => {
    // `RZCW82JZ5EK` alone means nothing without a cheat sheet — the phone's custom name next to it.
    listMock.mockResolvedValue({
      entries: [{ ...ENTRY, deviceName: 'Pixel Anny' }],
      nextBefore: null,
    });
    renderScreen(<AuditLog />);
    expect(await screen.findByText('Pixel Anny')).toBeInTheDocument();
    expect(screen.getByText('SERIAL1')).toBeInTheDocument();
  });
});
