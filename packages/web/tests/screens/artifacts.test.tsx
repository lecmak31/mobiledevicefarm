import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const listMock = vi.fn();
vi.mock('../../src/lib/api.js', () => ({
  artifactApi: {
    list: () => listMock(),
    downloadUrl: (id: string) => `/api/v1/artifacts/${id}/download`,
  },
  getToken: () => 'token-testowy',
}));

const { default: Artifacts } = await import('../../src/pages/Artifacts.js');

const ARTIFACT = {
  id: 'a1',
  kind: 'logcat',
  sizeBytes: 242000,
  lineCount: 9098,
  createdAt: new Date('2026-09-04T12:00:00Z').toISOString(),
  sessionId: 's1',
  serial: 'SERIAL1',
  providerId: 'provider-1',
};

/**
 * Session artifacts.
 *
 * The log collects itself, so the screen answers two questions: what do I have and
 * can it still be downloaded. The DB entry outlives the file.
 */
describe('Artifacts screen', () => {
  beforeEach(() => {
    listMock.mockReset();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('shows collected logs', async () => {
    listMock.mockResolvedValue({ artifacts: [ARTIFACT] });
    renderScreen(<Artifacts />);

    expect(await screen.findByText('SERIAL1')).toBeInTheDocument();
    // "logcat" is also an option in the kind filter — take the row cell.
    expect(screen.getByRole('cell', { name: 'logcat' })).toBeInTheDocument();
    expect(screen.getByText('236 KB')).toBeInTheDocument();
    // The count follows the UI language (English here), not the machine's locale.
    expect(screen.getByText('9,098')).toBeInTheDocument();
  });

  it('says plainly that there is nothing', async () => {
    listMock.mockResolvedValue({ artifacts: [] });
    renderScreen(<Artifacts />);

    expect(await screen.findByText(/brak artefakt|no artifacts/i)).toBeInTheDocument();
  });

  it('downloads the file with the auth header', async () => {
    // A plain link won't add the header, so the download goes through fetch — and
    // that's exactly what needs checking.
    listMock.mockResolvedValue({ artifacts: [ARTIFACT] });
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      blob: async () => new Blob(['x']),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderScreen(<Artifacts />);
    await userEvent.click(await screen.findByRole('button', { name: /pobierz|download/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers.Authorization).toBe('Bearer token-testowy');
  });

  it('explains when the file is gone from the provider', async () => {
    // 410 means "the entry stayed, the file is gone". Without an explanation it
    // looks like a download failure.
    listMock.mockResolvedValue({ artifacts: [ARTIFACT] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 410, ok: false }));

    renderScreen(<Artifacts />);
    await userEvent.click(await screen.findByRole('button', { name: /pobierz|download/i }));

    expect(await screen.findByText(/nie ma już|no longer/i)).toBeInTheDocument();
  });
});

/**
 * Filters and grouping.
 *
 * The flat list grew faster than anything could be found in it. The screen groups
 * (by session by default) and filters by kind, person, and typed text.
 */
describe('Artifacts - filters and grouping', () => {
  const MANY = [
    { id: 'a1', kind: 'logcat', sizeBytes: 100000, lineCount: 10, createdAt: '2026-09-04T12:00:00Z', sessionId: 's1', serial: 'SERIAL1', providerId: 'p', userEmail: 'ala@x', userName: 'Ala', sessionStartedAt: '2026-09-04T11:00:00Z' },
    { id: 'a2', kind: 'actions', sizeBytes: 2000, lineCount: 42, createdAt: '2026-09-04T12:01:00Z', sessionId: 's1', serial: 'SERIAL1', providerId: 'p', userEmail: 'ala@x', userName: 'Ala', sessionStartedAt: '2026-09-04T11:00:00Z' },
    { id: 'a3', kind: 'logcat', sizeBytes: 300000, lineCount: 99, createdAt: '2026-09-05T09:00:00Z', sessionId: 's2', serial: 'SERIAL2', providerId: 'p', userEmail: 'bob@x', userName: 'Bob', sessionStartedAt: '2026-09-05T08:30:00Z' },
  ];

  beforeEach(() => {
    listMock.mockReset();
    vi.stubGlobal('fetch', vi.fn());
    listMock.mockResolvedValue({ artifacts: MANY });
  });

  it('groups by session by default - both devices as headers', async () => {
    renderScreen(<Artifacts />);
    expect(await screen.findByText('SERIAL1')).toBeInTheDocument();
    expect(screen.getByText('SERIAL2')).toBeInTheDocument();
    // session s1 has two artifacts (logcat + actions) in one group
    expect(screen.getByRole('cell', { name: 'actions' })).toBeInTheDocument();
  });

  it('the kind filter narrows to the chosen type', async () => {
    renderScreen(<Artifacts />);
    await screen.findByText('SERIAL1');
    await userEvent.selectOptions(screen.getByLabelText(/rodzaj|type/i), 'actions');
    expect(screen.getByRole('cell', { name: 'actions' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'logcat' })).not.toBeInTheDocument();
  });

  it('the person filter appears with several people and narrows', async () => {
    renderScreen(<Artifacts />);
    await screen.findByText('SERIAL1');
    await userEvent.selectOptions(screen.getByLabelText(/osoba|user/i), 'bob@x');
    expect(screen.getByText('SERIAL2')).toBeInTheDocument();
    expect(screen.queryByText('SERIAL1')).not.toBeInTheDocument();
  });

  it('searching by device serial narrows the groups', async () => {
    renderScreen(<Artifacts />);
    await screen.findByText('SERIAL1');
    await userEvent.type(screen.getByPlaceholderText(/szukaj|search/i), 'SERIAL2');
    expect(screen.getByText('SERIAL2')).toBeInTheDocument();
    expect(screen.queryByText('SERIAL1')).not.toBeInTheDocument();
  });
});
