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
describe('Pulpit', () => {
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
  it('pokazuje ostrzeżenia, gdy farma coś zgłasza', async () => {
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

  it('nie pokazuje ramki ostrzeżeń, gdy nie ma czego zgłaszać', async () => {
    renderScreen(<Dashboard />);

    await screen.findByText('3');
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
  });

  it('brak ostrzeżeń nie gasi reszty pulpitu', async () => {
    // The dashboard queries them separately; a failure of this one route must not
    // take away the numbers, which are independent.
    alertsMock.mockRejectedValue(new Error('500'));
    renderScreen(<Dashboard />);

    expect(await screen.findByText('3')).toBeInTheDocument();
  });

  it('pokazuje liczby z serwera', async () => {
    renderScreen(<Dashboard />);
    await waitFor(() => expect(live).toHaveBeenCalled());
    expect(document.body.textContent).toContain('2');
  });

  it('nie gaśnie, gdy odświeżenie się nie powiedzie', async () => {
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
  it('odmowa dla jednego panelu nie gasi pozostałych', async () => {
    topUsers.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
    renderScreen(<Dashboard />);

    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.queryByText(/top users/i)).not.toBeInTheDocument();
  });

});

describe('Logowanie', () => {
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
  it('używa własnej etykiety pola logowania z ustawień farmy', async () => {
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

  it('formularz rejestracji też używa własnej etykiety (auth.identifierLabel)', async () => {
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

  it('etykieta z samych spacji wraca do domyślnej „Name”', async () => {
    publicInfoMock.mockResolvedValue({
      version: '0.3.0', commit: 'abc1234', builtAt: null, announcement: null,
      signupOpen: true, identifierLabel: '   ',
    });
    renderScreen(<Login />);
    expect(await screen.findByLabelText(/^(name or e-mail|nazwa lub e-mail)$/i)).toBeInTheDocument();
  });

  it('awaria (critical) na ekranie logowania: czerwona karta bez zamykania', async () => {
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

  it('informacja na ekranie logowania da się zamknąć', async () => {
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

  it('przy otwartej rejestracji proponuje założenie konta', async () => {
    renderScreen(<Login />);
    expect(await screen.findByRole('button', { name: /create one|załóż je/i })).toBeInTheDocument();
  });

  it('pozwala przejść do zakładania konta i z powrotem', async () => {
    renderScreen(<Login />);

    await userEvent.click(await screen.findByRole('button', { name: /create one|załóż je/i }));
    expect(screen.getByLabelText(/^(nazwa|name)$/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /sign in|zaloguj się/i }));
    expect(screen.queryByLabelText(/^(nazwa|name)$/i)).not.toBeInTheDocument();
  });

  it('zakłada konto i od razu wpuszcza do środka', async () => {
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

  it('nie pozwala na nazwę ze spacją — nazwą się logujesz', async () => {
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

  it('nie zakłada konta, gdy hasła się różnią', async () => {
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

  it('nie proponuje rejestracji, gdy administrator ją zamknął', async () => {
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

  it('logowanie przyjmuje nazwę, nie tylko adres', async () => {
    renderScreen(<Login />);
    await userEvent.type(await screen.findByLabelText(/nazwa lub|name or/i), 'anna');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'mojeHaslo8');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));

    await waitFor(() => expect(loginMock).toHaveBeenCalledWith('anna', 'mojeHaslo8'));
  });

  it('podaje wersję farmy jeszcze przed zalogowaniem', async () => {
    // A "doesn't work" report without a version starts with a question the
    // reporter usually can't answer — and the login screen is also reached by
    // someone who precisely can't log in.
    renderScreen(<Login />);
    expect(await screen.findByText(/0\.2\.0/)).toBeInTheDocument();
  });

  it('pokazuje komunikat o planowanej przerwie', async () => {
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

  it('działa, gdy farma nie odpowie na pytanie o wersję', async () => {
    publicInfoMock.mockRejectedValue(new Error('bez sieci w teście'));
    // You can log in without the version, not without the form — this route must
    // not block the screen where all work begins.
    renderScreen(<Login />);
    expect(
      await screen.findByRole('button', { name: /zaloguj|sign in|log in/i })
    ).toBeInTheDocument();
  });

  it('wysyła podane dane', async () => {
    renderScreen(<Login />);

    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'tajneHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));

    await waitFor(() =>
      expect(loginMock).toHaveBeenCalledWith('anna@example.com', 'tajneHaslo123')
    );
  });

  it('pokazuje Caps Lock przy logowaniu i usuwa ostrzeżenie po opuszczeniu pola', async () => {
    renderScreen(<Login />);
    const field = screen.getByLabelText(/hasło|password/i);
    await userEvent.click(field);
    fireEvent.keyDown(field, { key: 'A', modifierCapsLock: true });
    expect(screen.getByRole('status')).toHaveTextContent(/caps lock.*(is on|włączony)/i);
    await userEvent.click(screen.getByLabelText(/e-?mail/i));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('pokazuje Caps Lock w obu polach hasła podczas rejestracji', async () => {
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

  it('tłumaczy odmowę logowania na komunikat o nieprawidłowych danych', async () => {
    loginMock.mockRejectedValue(new Error('Invalid email or password'));
    renderScreen(<Login />);
    await userEvent.type(screen.getByLabelText(/e-?mail/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/hasło|password/i), 'zleHaslo12345');
    await userEvent.click(screen.getByRole('button', { name: /zaloguj|sign in|log in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/check your credentials|sprawdź/i);
  });

  it('pokazuje powód odmowy', async () => {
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
