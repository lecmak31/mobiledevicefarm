import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const removeMock = vi.fn();
const setPasswordMock = vi.fn();
const listMock = vi.fn();
const updateMock = vi.fn();
const registerMock = vi.fn();
const teamsMock = vi.fn();
const publicInfoMock = vi.fn(() => Promise.resolve({}));

vi.mock('../../src/lib/api.js', () => ({
  userApi: {
    list: () => listMock(),
    update: (id: string, d: unknown) => updateMock(id, d),
    remove: (id: string) => removeMock(id),
    setPassword: (id: string, password: string) => setPasswordMock(id, password),
  },
  teamApi: { list: () => teamsMock() },
  auth: { register: (d: unknown) => registerMock(d) },
  // The screen reads the custom identifier-field label via usePublicInfo.
  publicApi: { info: () => publicInfoMock() },
}));

// Who is looking decides what can be touched (super-admin rows, the super-admin role).
let myRole = 'super-admin';
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: { id: 'me', name: 'Me', role: myRole } }),
}));

const { default: AdminUsers } = await import('../../src/pages/AdminUsers.js');

const USER = {
  id: 'u1',
  email: 'anna@example.com',
  name: 'Anna',
  role: 'tester',
  teamId: null,
  isActive: true,
  lastLoginAt: null,
};

/**
 * User management.
 *
 * Since signup was closed this is the only place anyone can get an account — the
 * screen must carry that, along with role and team, since they determine what the
 * person sees at all.
 */
describe('User management screen', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ users: [USER] });
    updateMock.mockReset().mockResolvedValue({ user: USER });
    registerMock.mockReset().mockResolvedValue({ user: USER });
    teamsMock.mockReset().mockResolvedValue({ teams: [{ id: 'z1', name: 'Zespół A' }] });
    publicInfoMock.mockReset().mockResolvedValue({});
  });

  it('the column and search use the custom identifier label (auth.identifierLabel)', async () => {
    publicInfoMock.mockResolvedValue({ identifierLabel: 'Numer pracownika' });
    renderScreen(<AdminUsers />);
    expect(await screen.findByRole('columnheader', { name: 'Numer pracownika' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /numer pracownika/i })).toBeInTheDocument();
  });

  it('shows users with role and status', async () => {
    renderScreen(<AdminUsers />);
    expect(await screen.findByText('Anna')).toBeInTheDocument();
    expect(screen.getByText('anna@example.com')).toBeInTheDocument();
  });

  it('creates an account with a role and team', async () => {
    renderScreen(<AdminUsers />);

    await userEvent.type(await screen.findByLabelText(/^e-?mail$/i), 'nowy@example.com');
    await userEvent.type(screen.getByLabelText(/^nazwa|^name$/i), 'Nowy');
    await userEvent.type(screen.getByLabelText(/hasło tymczasowe|temporary password/i), 'tymczasoweHaslo123');

    await userEvent.click(screen.getByRole('button', { name: /dodaj użytkownika|add user/i }));

    await waitFor(() => expect(registerMock).toHaveBeenCalled());
    const data = registerMock.mock.calls[0][0];
    expect(data.email).toBe('nowy@example.com');
    // Without a chosen role an account gets the lowest — raising privileges should
    // be deliberate.
    expect(data.role).toBe('viewer');
  });

  it('changes the role', async () => {
    renderScreen(<AdminUsers />);
    // The name in the label distinguishes the row field from the one in the
    // account-creation form — for the test and for a screen reader alike.
    const role = await screen.findByLabelText(/rola: anna|role: anna/i);
    await userEvent.selectOptions(role, 'team-lead');
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith('u1', { role: 'team-lead' }));
  });

  it('deactivates an account', async () => {
    renderScreen(<AdminUsers />);
    await userEvent.click(await screen.findByRole('button', { name: /dezaktywuj|deactivate/i }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith('u1', { isActive: false }));
  });

  it('shows an error when the address is already taken', async () => {
    // Without a message the form looks as if nothing happened.
    registerMock.mockRejectedValue(new Error('User with this email already exists'));
    renderScreen(<AdminUsers />);

    await userEvent.type(await screen.findByLabelText(/^e-?mail$/i), 'anna@example.com');
    await userEvent.type(screen.getByLabelText(/^nazwa|^name$/i), 'Anna');
    await userEvent.type(screen.getByLabelText(/hasło tymczasowe|temporary password/i), 'tymczasoweHaslo123');
    await userEvent.click(screen.getByRole('button', { name: /dodaj użytkownika|add user/i }));

    expect(await screen.findByText(/already exists|istnieje/i)).toBeInTheDocument();
  });

  /**
   * Role description right at the point of choosing.
   *
   * The reference at the top of the screen explains roles, but the role is assigned
   * in the row — and that's where you need to know what you're picking. Without it
   * "viewer" looks like a full account until someone tries to take a phone.
   */
  it('role options carry a short description, not just the name', async () => {
    renderScreen(<AdminUsers />);
    await screen.findByText('anna@example.com');

    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options.some((o) => o?.includes('viewer') && /view only|tylko podgląd/i.test(o))).toBe(true);
    expect(options.some((o) => o?.includes('tester') && /works on phones|praca na telefonach/i.test(o))).toBe(true);
  });

  it('the new account form describes roles too', async () => {
    // This is where a new account is decided: a role picked "by eye" ends up as a
    // person who sees phones but can't take them.
    renderScreen(<AdminUsers />);
    await screen.findByText('anna@example.com');

    const form = screen.getAllByRole('combobox')[0];
    const options = [...form.querySelectorAll('option')].map((o) => o.textContent);
    expect(options.every((o) => o?.includes('—')), 'któraś opcja bez opisu').toBe(true);
  });

  it('below the picker you can see what the current role means', async () => {
    renderScreen(<AdminUsers />);
    await screen.findByText('anna@example.com');

    // The mock account has the `tester` role.
    expect(screen.getAllByText(/works on phones|praca na telefonach/i).length).toBeGreaterThan(0);
  });


  /**
   * Setting a password for someone who forgot theirs.
   *
   * The farm can't send email, so without this the only option was deleting the
   * account and signing up again — which loses the role and team.
   */
  it('sets a password for the chosen account', async () => {
    setPasswordMock.mockReset().mockResolvedValue({ message: 'Password set' });
    renderScreen(<AdminUsers />);

    const row = (await screen.findAllByRole('row'))[1];
    await userEvent.click(
      within(row).getByRole('button', { name: /nadaj hasło|set password/i })
    );

    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'noweHaslo8');
    await userEvent.click(within(dialog).getByRole('button', { name: /zapisz|save/i }));

    await waitFor(() => expect(setPasswordMock).toHaveBeenCalled());
    expect(setPasswordMock.mock.calls[0][1]).toBe('noweHaslo8');
  });

  it('does not set a password after cancelling', async () => {
    setPasswordMock.mockReset();
    renderScreen(<AdminUsers />);

    const row = (await screen.findAllByRole('row'))[1];
    await userEvent.click(
      within(row).getByRole('button', { name: /nadaj hasło|set password/i })
    );
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /anuluj|cancel/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(setPasswordMock).not.toHaveBeenCalled();
  });

  // The API refuses these for an admin (super_admin_protected / role_not_allowed);
  // the screen must not offer them in the first place.
  it('an admin gets no actions on a super-admin and no super-admin role to grant', async () => {
    myRole = 'admin';
    try {
      listMock.mockResolvedValue({ users: [USER, { ...USER, id: 'root', name: 'Root', email: 'root@example.com', role: 'super-admin' }] });
      renderScreen(<AdminUsers />);
      const rootRow = (await screen.findByText('Root')).closest('tr')!;
      expect(within(rootRow).queryByRole('button')).not.toBeInTheDocument();
      expect(within(rootRow).getByText(/managed by a super-admin/i)).toBeInTheDocument();

      const annaRow = screen.getByText('Anna').closest('tr')!;
      const roleSelect = within(annaRow).getByRole('combobox', { name: 'Role: Anna' });
      expect(within(roleSelect).queryByRole('option', { name: /^super-admin/ })).not.toBeInTheDocument();
    } finally {
      myRole = 'super-admin';
    }
  });
});
