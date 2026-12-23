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
describe('Usage log screen', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ entries: [ENTRY], nextBefore: null });
    actionsMock.mockReset().mockResolvedValue({ actions: ['device.shell', 'user.login'] });
  });

  it('shows an event with person, device and detail', async () => {
    renderScreen(<AuditLog />);

    expect(await screen.findByText('anna@example.com')).toBeInTheDocument();
    // The event has a human label (the raw key sits in the tooltip); it appears
    // both in the row and in the filter list — take any occurrence.
    expect(screen.getAllByText('Shell command').length).toBeGreaterThan(0);
    expect(screen.getByText('SERIAL1')).toBeInTheDocument();
    expect(screen.getByText(/pm list packages/)).toBeInTheDocument();
  });

  it('does not show the session id in the details', async () => {
    // A technical identifier: it takes half the row and tells the reader nothing.
    // It's for correlating events, not for reading.
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');
    expect(screen.queryByText(/sesja-1/)).not.toBeInTheDocument();
  });

  it('prints nested details, not "[object Object]"', async () => {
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

  it('filters by person', async () => {
    renderScreen(<AuditLog />);
    await screen.findByText('anna@example.com');

    await userEvent.type(screen.getByLabelText(/osoba|person/i), 'anna@example.com');
    await userEvent.click(screen.getByRole('button', { name: /szukaj|search/i }));

    await waitFor(() => {
      const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
      expect(last.email).toBe('anna@example.com');
    });
  });

  it('does not send empty filters', async () => {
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

  it('loads older events by id', async () => {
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

  it('says plainly when nothing matches', async () => {
    listMock.mockResolvedValue({ entries: [], nextBefore: null });
    renderScreen(<AuditLog />);
    expect(await screen.findByText(/brak zdarzeń|no events/i)).toBeInTheDocument();
  });

  it('marks system events as "System" and reads the connection state', async () => {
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

  it('asks for the semantic layer by default, and the toggle reveals technical ones', async () => {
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

  it('collapses repeated events into one row with a counter', async () => {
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

  it('shows the login name in the Who column and hides the e-mail in a tooltip', async () => {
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

  it('shows the device name next to the serial', async () => {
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
