import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const listMock = vi.fn();
const createMock = vi.fn();
const revokeMock = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  tokenApi: {
    list: () => listMock(),
    create: (t: string, d: number) => createMock(t, d),
    revoke: (id: string) => revokeMock(id),
  },
}));

const { default: ApiTokens } = await import('../../src/pages/ApiTokens.js');

const TOKEN = {
  id: 't1',
  title: 'CI nocne',
  createdAt: new Date('2026-09-01T10:00:00Z').toISOString(),
  expiresAt: new Date('2026-12-01T10:00:00Z').toISOString(),
  lastUsedAt: null,
};

/**
 * API tokens.
 *
 * The secret is visible exactly once — at creation, since the DB stores only its
 * hash. Revoking deletes the token irreversibly, so the confirmation prompt isn't
 * decoration.
 */
describe('Ekran tokenów API', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ tokens: [TOKEN] });
    createMock.mockReset();
    revokeMock.mockReset().mockResolvedValue(undefined);
  });

  it('pokazuje istniejące tokeny', async () => {
    renderScreen(<ApiTokens />);
    expect(await screen.findByText('CI nocne')).toBeInTheDocument();
  });

  it('pokazuje sekret i gotowe wywołanie po utworzeniu', async () => {
    // There won't be a second chance, so besides the secret itself the screen also
    // gives a ready command to paste into CI.
    createMock.mockResolvedValue({ token: 'mdf_pelny_sekret_123', apiToken: TOKEN });
    renderScreen(<ApiTokens />);

    await userEvent.type(await screen.findByPlaceholderText(/./), 'Nowy token');
    await userEvent.click(screen.getByRole('button', { name: /utwórz|create/i }));

    const occurrences = await screen.findAllByText(/mdf_pelny_sekret_123/);
    expect(occurrences.length).toBeGreaterThanOrEqual(2);
    expect(occurrences.some((e) => e.textContent?.includes('curl'))).toBe(true);
  });

  it('pyta o potwierdzenie przed unieważnieniem', async () => {
    // The token is deleted irreversibly and everything using it stops working —
    // there's no undo, so a click in the row only opens the dialog.
    renderScreen(<ApiTokens />);

    await userEvent.click(await screen.findByRole('button', { name: /unieważnij|revoke/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(revokeMock).not.toHaveBeenCalled();
  });

  it('unieważnia po potwierdzeniu w dialogu', async () => {
    renderScreen(<ApiTokens />);

    await userEvent.click(await screen.findByRole('button', { name: /unieważnij|revoke/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /unieważnij|revoke/i }));
    await waitFor(() => expect(revokeMock).toHaveBeenCalledWith('t1'));
  });

  it('wyróżnia token po terminie ważności', async () => {
    // An expired token looks like any other on the list but doesn't work — the date
    // alone doesn't say that.
    listMock.mockResolvedValue({
      tokens: [{ ...TOKEN, expiresAt: new Date('2020-01-01T00:00:00Z').toISOString() }],
    });
    renderScreen(<ApiTokens />);

    expect(await screen.findByText(/wygas|expired/i)).toBeInTheDocument();
  });
});
