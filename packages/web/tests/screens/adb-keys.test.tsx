import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const listMock = vi.fn();
const addMock = vi.fn();
const removeMock = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  adbKeyApi: {
    list: () => listMock(),
    add: (k: string, t?: string) => addMock(k, t),
    remove: (id: string) => removeMock(id),
  },
}));

const { default: AdbKeys } = await import('../../src/pages/AdbKeys.js');

const KEY = {
  id: 'k1',
  title: 'Laptop służbowy',
  fingerprint: 'ab:cd:ef:12:34',
  createdAt: new Date('2026-08-01T09:00:00Z').toISOString(),
};

/**
 * ADB keys.
 *
 * Without a registered key remote debugging bounces off a 412, so this screen is a
 * precondition for working with CI. Deleting a key cuts off access from that
 * machine — hence the confirmation.
 */
describe('ADB keys screen', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ keys: [KEY] });
    addMock.mockReset().mockResolvedValue({ key: KEY });
    removeMock.mockReset().mockResolvedValue(undefined);
  });

  it('shows keys by fingerprint', async () => {
    renderScreen(<AdbKeys />);
    expect(await screen.findByText('ab:cd:ef:12:34')).toBeInTheDocument();
    expect(screen.getByText('Laptop służbowy')).toBeInTheDocument();
  });

  it('adds a key pasted from a file', async () => {
    renderScreen(<AdbKeys />);

    const field = await screen.findByPlaceholderText(/QAAAA/);
    await userEvent.type(field, 'QAAAAB3NzaC1 user@host');
    await userEvent.click(screen.getByRole('button', { name: /dodaj|add/i }));

    await waitFor(() => expect(addMock).toHaveBeenCalled());
    expect(addMock.mock.calls[0][0]).toContain('QAAAAB3NzaC1');
  });

  it('asks for confirmation before deleting', async () => {
    // Deleting a key cuts off access from a machine someone is working on right
    // now — a click in the row only opens the dialog, it deletes nothing itself.
    renderScreen(<AdbKeys />);

    await userEvent.click(await screen.findByRole('button', { name: /usuń|remove|delete/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('deletes after confirmation in the dialog', async () => {
    renderScreen(<AdbKeys />);

    await userEvent.click(await screen.findByRole('button', { name: /usuń|remove|delete/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /usuń klucz|remove key/i }));
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith('k1'));
  });

  it('shows an error instead of staying silent when the key is invalid', async () => {
    addMock.mockRejectedValue(new Error('Nieprawidłowy format klucza'));
    renderScreen(<AdbKeys />);

    await userEvent.type(await screen.findByPlaceholderText(/QAAAA/), 'bzdura');
    await userEvent.click(screen.getByRole('button', { name: /dodaj|add/i }));

    expect(await screen.findByText(/nieprawidłowy/i)).toBeInTheDocument();
  });
});
