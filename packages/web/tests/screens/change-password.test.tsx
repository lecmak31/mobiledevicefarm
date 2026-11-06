import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';
import { auth } from '../../src/lib/api.js';

const changeMock = vi.fn();
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@example.com', name: 'Anna', role: 'tester', mustChangePassword: true },
    changePassword: changeMock,
    logout: vi.fn(),
  }),
}));

const { default: ChangePassword } = await import('../../src/pages/ChangePassword.js');

/**
 * Change password.
 *
 * The screen every new account passes through: the admin sets the password, so the
 * first login ends up here. It must show the requirements before anyone clicks, not
 * after the server refuses.
 */
describe('Ekran zmiany hasła', () => {
  beforeEach(() => {
    changeMock.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('zmienia hasło', async () => {
    renderScreen(<ChangePassword />);

    const fields = screen.getAllByLabelText(/hasł|password/i);
    await userEvent.type(fields[0], 'stareHaslo123');
    await userEvent.type(fields[1], 'noweDlugieHaslo123');
    if (fields[2]) await userEvent.type(fields[2], 'noweDlugieHaslo123');

    await userEvent.click(screen.getByRole('button', { name: /zmień|change/i }));
    await waitFor(() => expect(changeMock).toHaveBeenCalled());
  });

  it('blokuje hasło poniżej 12 znaków i pokazuje wymaganie API', async () => {
    renderScreen(<ChangePassword />);
    expect(screen.getByText(/12/)).toBeInTheDocument();

    const fields = screen.getAllByLabelText(/hasł|password/i);
    await userEvent.type(fields[0], 'stareHaslo123');
    await userEvent.type(fields[1], 'abcdefghijk');
    await userEvent.type(fields[2], 'abcdefghijk');

    const pressButton = screen.getByRole('button', { name: /zmień|change/i });
    expect(pressButton).toBeDisabled();
    await userEvent.click(pressButton);
    expect(changeMock).not.toHaveBeenCalled();

    await userEvent.type(fields[1], 'l');
    await userEvent.type(fields[2], 'l');
    expect(pressButton).toBeEnabled();
  });

  it('nie wysyła, gdy powtórzenie się nie zgadza', async () => {
    // A typo in the repeat would lock the account out — better to catch it on the
    // screen than to save it.
    renderScreen(<ChangePassword />);

    const fields = screen.getAllByLabelText(/hasł|password/i);
    if (fields.length < 3) return;

    await userEvent.type(fields[0], 'stareHaslo123');
    await userEvent.type(fields[1], 'noweDlugieHaslo123');
    await userEvent.type(fields[2], 'cosInnego456789');
    await userEvent.click(screen.getByRole('button', { name: /zmień|change/i }));

    expect(changeMock).not.toHaveBeenCalled();
  });

  it('pokazuje powód odmowy serwera', async () => {
    changeMock.mockRejectedValue(new Error('Hasło jest zbyt proste'));
    renderScreen(<ChangePassword />);

    const fields = screen.getAllByLabelText(/hasł|password/i);
    await userEvent.type(fields[0], 'stareHaslo123');
    await userEvent.type(fields[1], 'noweDlugieHaslo123');
    if (fields[2]) await userEvent.type(fields[2], 'noweDlugieHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /zmień|change/i }));

    expect(await screen.findByText(/zbyt proste/i)).toBeInTheDocument();
  });

  it('pokazuje szczegół walidacji API zamiast Validation failed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Validation failed',
      details: { newPassword: ['String must contain at least 12 character(s)'] },
    }), { status: 400 })));
    changeMock.mockImplementation(auth.changePassword);
    renderScreen(<ChangePassword />);
    const fields = screen.getAllByLabelText(/hasł|password/i);
    await userEvent.type(fields[0], 'stareHaslo123');
    await userEvent.type(fields[1], 'noweDlugieHaslo123');
    await userEvent.type(fields[2], 'noweDlugieHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /zmień|change/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/new password:.*at least 12|nowe hasło:.*co najmniej 12/i);
    expect(screen.queryByText('Validation failed')).not.toBeInTheDocument();
  });

  it('zachowuje powód odmowy API przy błędnym obecnym haśle (401)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Obecne hasło jest nieprawidłowe',
    }), { status: 401 })));
    changeMock.mockImplementation(auth.changePassword);
    renderScreen(<ChangePassword />);
    const fields = screen.getAllByLabelText(/hasł|password/i);
    await userEvent.type(fields[0], 'zleHaslo12345');
    await userEvent.type(fields[1], 'noweDlugieHaslo123');
    await userEvent.type(fields[2], 'noweDlugieHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /zmień|change/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/current password is incorrect|obecne hasło jest nieprawidłowe/i);
  });

  it('ostrzega o Caps Lock w każdym polu hasła i chowa komunikat po wyłączeniu', async () => {
    renderScreen(<ChangePassword />);
    for (const field of screen.getAllByLabelText(/hasł|password/i)) {
      await userEvent.click(field);
      fireEvent.keyDown(field, { key: 'A', modifierCapsLock: true });
      expect(screen.getByRole('status')).toHaveTextContent(/caps lock.*(is on|włączony)/i);
      fireEvent.keyUp(field, { key: 'CapsLock', modifierCapsLock: false });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    }
  });
});
