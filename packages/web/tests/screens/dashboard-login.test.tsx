import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const publicInfoMock = vi.fn();
const signupMock = vi.fn();
const live = vi.fn();
const sessions = vi.fn();
const topDevices = vi.fn();
const topUsers = vi.fn();
const utilization = vi.fn();
const fleet = vi.fn();
const composition = vi.fn();
const loginMock = vi.fn();
const alertsMock = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  analyticsApi: {
    live: () => live(),
    sessions: () => sessions(),
    topDevices: () => topDevices(),
    topUsers: () => topUsers(),
    utilization: () => utilization(),
    fleetHealth: () => fleet(),
    fleetComposition: () => composition(),
  },
  alertApi: { list: () => alertsMock() },
  // The login screen asks for the farm version and announcement.
  publicApi: { info: () => publicInfoMock() },
  auth: { signup: (...a: unknown[]) => signupMock(...a) },
}));

vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ login: loginMock, user: null, loading: false }),
}));

const { default: Dashboard } = await import('../../src/pages/Dashboard.js');
const { default: Login } = await import('../../src/pages/Login.js');

/**
 * Dashboard and login.
 *
 * The dashboard refreshes itself every dozen seconds or so, so it must tolerate a
 * brief missing response without blanking the screen. Login is the only way into
 * the app — an error message matters there more than anywhere else.
 */
describe('Dashboard', () => {
  beforeEach(() => {
    live.mockReset().mockResolvedValue({
      devices: { total: 3, online: 2, busy: 1, offline: 0 },
      activeSessions: 1,
    });
    sessions.mockReset().mockResolvedValue({ sessions: [] });
    topDevices.mockReset().mockResolvedValue({ devices: [] });
    topUsers.mockReset().mockResolvedValue({ users: [] });
    utilization.mockReset().mockResolvedValue({ utilization: [] });
    fleet.mockReset().mockResolvedValue({
      connection: { total: 3, online: 2, busy: 1, offline: 0, unauthorized: 0 },
      sim: { known: 3, withSim: 2, percent: 67 },
      watchlist: [],
    });
    composition.mockReset().mockResolvedValue({
      byModel: [{ label: 'Pixel 7', count: 2 }],
      byOs: [{ label: '14', count: 2 }],
    });
    alertsMock.mockReset().mockResolvedValue({ alerts: [] });
  });

  /**
   * Farm status alerts.
   *
   * We show them only when there are any: an "all good" banner shown permanently
   * trains the eye to skip it and stops working exactly when it starts being needed.
   */
  it('shows alerts when the farm reports something', async () => {
    alertsMock.mockResolvedValue({
      alerts: [
        {
          id: 'a1',
          kind: 'offline',
          severity: 'critical',
          // A sentence stored by the server: Polish and with the time from
          // detection. The dashboard should ignore it.
          message: 'Galaxy A34 (SER1) nie odzywa się od 12 min',
          details: { serial: 'SER1', since: new Date(Date.now() - 3 * 3_600_000).toISOString() },
          openedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          serial: 'SER1',
          model: 'Galaxy A34',
        },
      ],
    });
    renderScreen(<Dashboard />);

    // Time counted from the last signal, in the UI language.
    expect(await screen.findByText(/has been silent for 3 h/i)).toBeInTheDocument();
    expect(screen.queryByText(/nie odzywa się od 12 min/)).not.toBeInTheDocument();
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
  });

  it('does not show the alerts frame when there is nothing to report', async () => {
    renderScreen(<Dashboard />);

    await screen.findByText('3');
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
  });

  it('no alerts does not blank the rest of the dashboard', async () => {
    // The dashboard queries them separately; a failure of this one route must not
    // take away the numbers, which are independent.
    alertsMock.mockRejectedValue(new Error('500'));
    renderScreen(<Dashboard />);

    expect(await screen.findByText('3')).toBeInTheDocument();
  });

  it('shows the numbers from the server', async () => {
    renderScreen(<Dashboard />);
    await waitFor(() => expect(live).toHaveBeenCalled());
    expect(document.body.textContent).toContain('2');
  });

  it('does not go blank when a refresh fails', async () => {
    // The dashboard polls the server every 15 seconds; one failed response must not
    // leave a blank screen.
    live.mockRejectedValue(new Error('chwilowy brak łączności'));
    renderScreen(<Dashboard />);

    await waitFor(() => expect(live).toHaveBeenCalled());
    expect(document.body.textContent).not.toBe('');
  });

  /**
   * A panel without permission must not blank the dashboard.
   *
   * The user ranking needs the `analytics:view` permission, which a tester lacks.
   * When all panels went through one `Promise.all`, this single refusal left the
   * tester a blank screen instead of the numbers they're allowed to see.
   */
  it('a refusal for one panel does not blank the others', async () => {
    topUsers.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
    renderScreen(<Dashboard />);

    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.queryByText(/top users/i)).not.toBeInTheDocument();
  });

});

describe('Login', () => {
  beforeEach(() => {
    loginMock.mockReset().mockResolvedValue(undefined);
    // The login screen offers signup only when the farm confirms it's open — so
    // tests of this path must provide that response.
    publicInfoMock.mockReset().mockResolvedValue({
      version: '0.2.0',
      commit: 'abc1234',
      builtAt: null,
      announcement: null,
      signupOpen: true,
    });
    signupMock.mockReset().mockResolvedValue({ user: {} });
    sessionStorage.clear();
  });

  /**
   * Self-service account signup.
   *
   * A farm makes sense when someone gets an address, comes in, and uses it. The
   * login screen is the only one such a person sees, so signup has to be here — a
   * separate page would mean they'd have to guess it exists.
   */
  it('uses the custom login field label from farm settings', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.3.0',
      commit: 'abc1234',
      builtAt: null,
      announcement: null,
      signupOpen: true,
      identifierLabel: 'Login',
    });
    renderScreen(<Login />);
    // Instead of "Name or e-mail" — "Login or e-mail" (tests run in English).
    expect(
      await screen.findByLabelText(/login (or|lub) e-?mail/i)
    ).toBeInTheDocument();
  });

  it('the signup form uses the custom label too (auth.identifierLabel)', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.3.0', commit: 'abc1234', builtAt: null, announcement: null,
      signupOpen: true, identifierLabel: 'Login',
    });
    renderScreen(<Login />);
    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));
    const field = screen.getByLabelText(/^login$/i);
    await userEvent.type(field, 'anna kowalska');
    // The no-spaces rule speaks with the same label.
    expect(screen.getByText(/login cannot contain spaces|login nie może zawierać spacji/i)).toBeInTheDocument();
  });

  it('a whitespace-only label falls back to the default "Name"', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.3.0', commit: 'abc1234', builtAt: null, announcement: null,
      signupOpen: true, identifierLabel: '   ',
    });
    renderScreen(<Login />);
    expect(await screen.findByLabelText(/^(name or e-mail|nazwa lub e-mail)$/i)).toBeInTheDocument();
  });

  it('an outage (critical) on the login screen: a red card that cannot be dismissed', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.2.0', commit: 'abc1234', builtAt: null,
      announcement: { text: 'Farma wyłączona do 14:00', level: 'critical' },
      signupOpen: true,
    });
    renderScreen(<Login />);
    const card = (await screen.findByText('Farma wyłączona do 14:00')).closest('[role="status"]')!;
    expect(card.className).toMatch(/bg-danger-surface/);
    expect(card.className).toMatch(/rounded-lg/);
    expect(screen.queryByRole('button', { name: /dismiss|zamknij/i })).not.toBeInTheDocument();
  });

  it('info on the login screen can be dismissed', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.2.0', commit: 'abc1234', builtAt: null,
      announcement: { text: 'Nowe telefony w szafie', level: 'info' },
      signupOpen: true,
    });
    renderScreen(<Login />);
    const card = (await screen.findByText('Nowe telefony w szafie')).closest('[role="status"]')!;
    expect(card.className).toMatch(/bg-info-surface/);
    await userEvent.click(screen.getByRole('button', { name: /dismiss|zamknij/i }));
    expect(screen.queryByText('Nowe telefony w szafie')).not.toBeInTheDocument();
  });

  it('offers account creation when signup is open', async () => {
    renderScreen(<Login />);
    expect(await screen.findByRole('button', { name: /create one|załóż je/i })).toBeInTheDocument();
  });

  it('lets you go to account creation and back', async () => {
    renderScreen(<Login />);

    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));
    expect(screen.getByLabelText(/^(nazwa|name)$/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /sign in|zaloguj się/i }));
    expect(screen.queryByLabelText(/^(nazwa|name)$/i)).not.toBeInTheDocument();
  });

  it('creates an account and lets you straight in', async () => {
    // The person just set the password themselves, so asking them right after to
    // log in with that same password would be a step with no content.
    renderScreen(<Login />);
    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/^(nazwa|name)$/i), 'anna');
    await userEvent.type(screen.getByLabelText(/^(hasło|password)$/i), 'mojeHaslo8');
    await userEvent.type(screen.getByLabelText(/powtórz hasło|repeat the password/i), 'mojeHaslo8');
    await userEvent.click(screen.getByRole('button', { name: /create account|załóż konto/i }));

    await waitFor(() =>
      expect(signupMock).toHaveBeenCalledWith({
        email: 'anna@example.com',
        name: 'anna',
        password: 'mojeHaslo8',
      })
    );
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith('anna', 'mojeHaslo8'));
  });

  it('does not allow a name with a space - you log in with the name', async () => {
    renderScreen(<Login />);
    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/^(nazwa|name)$/i), 'anna kowalska');
    await userEvent.type(screen.getByLabelText(/^(hasło|password)$/i), 'mojeHaslo8');
    await userEvent.type(screen.getByLabelText(/powtórz hasło|repeat the password/i), 'mojeHaslo8');

    expect(
      screen.getByText(/nie może zawierać spacji|cannot contain spaces/i)
    ).toBeInTheDocument();

    // The button is disabled, so signup doesn't fire.
    await userEvent.click(screen.getByRole('button', { name: /create account|załóż konto/i }));
    expect(signupMock).not.toHaveBeenCalled();
  });

  it('does not create the account when the passwords differ', async () => {
    // A typo in a single field would create an account with a password nobody
    // knows: after signup we let them straight in, so they'd only find out at the
    // next login — and the farm has no password recovery.
    renderScreen(<Login />);
    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/^(nazwa|name)$/i), 'anna');
    await userEvent.type(screen.getByLabelText(/^(hasło|password)$/i), 'mojeHaslo8');
    await userEvent.type(screen.getByLabelText(/powtórz hasło|repeat the password/i), 'mojeHaslo9');

    expect(screen.getByText(/nie są identyczne|do not match/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create account|załóż konto/i })).toBeDisabled();
    expect(signupMock).not.toHaveBeenCalled();
  });

  it('does not offer signup when the admin has closed it', async () => {
    // Hiding the link is UI tidiness, not a safeguard — the refusal itself lives in
    // the signup route and has its own test on the server side.
    publicInfoMock.mockResolvedValue({
      version: '0.2.0',
      commit: 'abc1234',
      builtAt: null,
      announcement: null,
      signupOpen: false,
    });
    renderScreen(<Login />);

    expect(await screen.findByLabelText(/nazwa lub|name or/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /create one|załóż je/i })
    ).not.toBeInTheDocument();
  });

  it('login accepts a name, not just an address', async () => {
    renderScreen(<Login />);
    await userEvent.type(await screen.findByLabelText(/nazwa lub|name or/i), 'anna');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'mojeHaslo8');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith('anna', 'mojeHaslo8'));
  });

  it('shows the farm version before logging in', async () => {
    // A "doesn't work" report without a version starts with a question the
    // reporter usually can't answer — and the login screen is also reached by
    // someone who precisely can't log in.
    renderScreen(<Login />);
    expect(await screen.findByText(/0\.2\.0/)).toBeInTheDocument();
  });

  it('shows the planned-maintenance announcement', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.2.0',
      commit: 'abc1234',
      builtAt: null,
      announcement: { text: 'Sobota 12.09: wymiana huba', level: 'warning' },
      signupOpen: true,
    });
    renderScreen(<Login />);
    expect(await screen.findByText('Sobota 12.09: wymiana huba')).toBeInTheDocument();
  });

  it('works when the farm does not answer the version request', async () => {
    publicInfoMock.mockRejectedValue(new Error('bez sieci w teście'));
    // You can log in without the version, not without the form — this route must
    // not block the screen where all work begins.
    renderScreen(<Login />);
    expect(
      await screen.findByRole('button', { name: /zaloguj|sign in|log in/i })
    ).toBeInTheDocument();
  });

  it('submits the entered credentials', async () => {
    renderScreen(<Login />);

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'tajneHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));

    await waitFor(() =>
      expect(loginMock).toHaveBeenCalledWith('anna@example.com', 'tajneHaslo123')
    );
  });

  it('shows Caps Lock at login and removes the warning after leaving the field', async () => {
    renderScreen(<Login />);
    const field = screen.getByLabelText(/hasło|password/i);
    await userEvent.click(field);
    fireEvent.keyDown(field, { key: 'A', modifierCapsLock: true });
    expect(screen.getByRole('status')).toHaveTextContent(/caps lock.*(is on|włączony)/i);
    await userEvent.click(screen.getByLabelText(/e-?mail/i));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows Caps Lock in both password fields during signup', async () => {
    publicInfoMock.mockResolvedValue({ signupOpen: true });
    renderScreen(<Login />);
    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));
    const fields = screen.getAllByLabelText(/hasło|password/i);
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      await userEvent.click(field);
      fireEvent.keyDown(field, { key: 'A', modifierCapsLock: true });
      expect(screen.getByRole('status')).toHaveTextContent(/caps lock.*(is on|włączony)/i);
      fireEvent.keyUp(field, { key: 'CapsLock', modifierCapsLock: false });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    }
  });

  it('turns a login refusal into an invalid-credentials message', async () => {
    loginMock.mockRejectedValue(new Error('Invalid email or password'));
    renderScreen(<Login />);
    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'zleHaslo12345');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/check your credentials|sprawdź/i);
  });

  it('shows the refusal reason', async () => {
    // "Nothing happened" after a click is the worst possible response on the login
    // screen.
    // ApiError already carries the unpacked server message — the screen should show
    // it directly, not print raw JSON.
    loginMock.mockRejectedValue(new Error('Nieprawidłowy e-mail lub hasło'));
    renderScreen(<Login />);

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'zle');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));

    expect(await screen.findByText(/nieprawidłowy/i)).toBeInTheDocument();
  });
});
