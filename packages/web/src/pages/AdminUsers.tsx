import { notifyError, notifyInfo } from '../lib/notices.js';
import { useState, useEffect, useCallback } from 'react';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { userApi, teamApi, auth } from '../lib/api.js';
import { useI18n, type TranslationKey } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';
import { USER_ROLES } from '@mdf/shared';
import RolesReference from '../components/admin/RolesReference.js';
import { usePublicInfo } from '../lib/public-info.js';
import { useAuth } from '../lib/auth-context.js';

const PAGE_SIZES = ['50', '100', '200', 'all'] as const;
type PageSize = (typeof PAGE_SIZES)[number];
/** Remembered per browser - a convenience, so a failed read just means the default. */
const PAGE_SIZE_KEY = 'mdf.adminUsers.pageSize';

function readPageSize(): PageSize {
  try {
    const v = localStorage.getItem(PAGE_SIZE_KEY);
    return (PAGE_SIZES as readonly string[]).includes(v ?? '') ? (v as PageSize) : '50';
  } catch {
    return '50';
  }
}

/** 1 … 4 5 6 … 26: first, last, and the current page with its neighbours; null = a gap. */
export function pageNumbers(current: number, count: number): (number | null)[] {
  const keep = new Set([1, count, current - 1, current, current + 1].filter((p) => p >= 1 && p <= count));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(p - sorted[i - 1] === 2 ? p - 1 : null);
    out.push(p);
  });
  return out;
}

export default function AdminUsers() {
  const { t, language } = useI18n();
  const info = usePublicInfo();
  // Same rule as the server: only a super-admin touches a super-admin or grants the role.
  const { user: me } = useAuth();
  const iAmSuper = me?.role === 'super-admin';
  const grantableRoles = USER_ROLES.filter((r) => iAmSuper || r !== 'super-admin');
  const isProtected = (role: string) => !iAmSuper && role === 'super-admin';
  // Custom label for the identifier field (e.g. "Login") — same as on the login screen.
  const nameLabel = info?.identifierLabel?.trim() || t('admin.colName');
  const [users, setUsers] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Account creation: with signup closed, this is the only way for anyone to be
  // able to log in at all.
  const [newUser, setNewUser] = useState({ email: '', name: '', password: '', role: 'viewer', teamId: '' });
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // Paging and search run on the server: the list can hold thousands of
  // accounts, and filtering only what was loaded used to hide everyone past
  // the first hundred.
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(readPageSize);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState<number | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setCreated(null);
    try {
      await auth.register({
        email: newUser.email,
        name: newUser.name,
        password: newUser.password,
        role: newUser.role,
        teamId: newUser.teamId || null,
      });
      setCreated(newUser.email);
      setNewUser({ email: '', name: '', password: '', role: 'viewer', teamId: '' });
      await loadUsers();
    } catch (err: any) {
      setError(err?.message ?? t('admin.createFailed'));
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    teamApi.list().then(d => setTeams(d.teams)).catch(() => {});
  }, []);

  // Typing settles for a moment before the server is asked, and a new search
  // starts from page 1 - otherwise the result could sit on a page past its end.
  // Only a real change of the phrase resets the page: without this check the
  // first run after mount sent someone who had already clicked "next" back to 1.
  useEffect(() => {
    const next = search.trim();
    if (next === query) return;
    const id = setTimeout(() => {
      setQuery(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [search, query]);

  const loadUsers = useCallback(async () => {
    try {
      const limit = pageSize === 'all' ? undefined : Number(pageSize);
      const data = await userApi.list({ q: query || undefined, page: limit ? page : undefined, limit });
      setUsers(data.users);
      setTotal(data.total);
      setTotalAll(data.totalAll);
    } catch {
      console.error('Failed to load users');
    } finally {
      setLoading(false);
    }
  }, [query, page, pageSize]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  function changePageSize(value: PageSize) {
    setPageSize(value);
    setPage(1);
    try { localStorage.setItem(PAGE_SIZE_KEY, value); } catch { /* private mode */ }
  }

  const pageCount = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(total / Number(pageSize)));
  const fmt = (n: number) => n.toLocaleString(language);
  const firstShown = users.length ? (pageSize === 'all' ? 1 : (page - 1) * Number(pageSize) + 1) : 0;
  const lastShown = firstShown ? firstShown + users.length - 1 : 0;

  async function handleRoleChange(userId: string, role: string) {
    try {
      await userApi.update(userId, { role });
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, role } : u))
      );
    } catch (err) {
      notifyError(t('admin.updateRoleFailed'), err);
    }
  }

  async function handleTeamChange(userId: string, teamId: string) {
    try {
      await userApi.update(userId, { teamId: teamId || null });
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, teamId: teamId || null } : u))
      );
    } catch (err) { notifyError(t('admin.updateTeamFailed'), err); }
  }

  /**
   * Account deletion.
   *
   * We confirm because, unlike deactivation, this can't be undone: the address and
   * name return to the pool and someone else can take them. The prompt shows the
   * account name — the list can be long and rows look alike.
   */
  /**
   * Setting a password for someone who forgot theirs.
   *
   * The farm can't send email, so there's no "forgot password" recovery. Without
   * this, the only option was deleting the account and signing up again — which
   * loses the role and team assignment.
   */
  const [grantsFor, setGrantsFor] = useState<{ id: string; name: string } | null>(null);
  const [newPassword, setNewPassword] = useState('');
  /** Generated reset code to show ONCE (null = none). */
  const [resetCode, setResetCode] = useState<{ name: string; code: string } | null>(null);
  /** Account awaiting delete confirmation (null = dialog closed). */
  const [userToRemove, setUserToRemove] = useState<{ id: string; name: string } | null>(null);

  async function handleSetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!grantsFor) return;
    try {
      await userApi.setPassword(grantsFor.id, newPassword);
      setGrantsFor(null);
      setNewPassword('');
      notifyInfo(t('admin.setPasswordSaved'));
    } catch (err: any) {
      notifyError(t('admin.setPasswordFailed'), err);
    }
  }

  async function handleGenerateResetCode(id: string, name: string) {
    try {
      const { code } = await userApi.generateResetCode(id);
      setResetCode({ name: name, code });
    } catch (err: any) {
      notifyError(t('admin.resetCodeFailed'), err);
    }
  }

  function handleDelete(userId: string, name: string) {
    setUserToRemove({ id: userId, name: name });
  }
  async function doDelete() {
    if (!userToRemove) return;
    const { id } = userToRemove;
    setUserToRemove(null);
    try {
      await userApi.remove(id);
      // Reload: the page shifts by one, and if it was the last row on the last
      // page, step back a page.
      if (users.length === 1 && page > 1) setPage(page - 1);
      else await loadUsers();
    } catch (err: any) {
      notifyError(t('admin.deleteFailed'), err);
    }
  }

  async function handleToggleActive(userId: string, isActive: boolean) {
    try {
      await userApi.update(userId, { isActive: !isActive });
      setUsers((prev) =>
        prev.map((u) =>
          u.id === userId ? { ...u, isActive: !isActive } : u
        )
      );
    } catch (err) {
      notifyError(t('admin.updateUserFailed'), err);
    }
  }


  if (loading) return <p className="text-content-muted">{t('common.loading')}</p>;

  return (
    <div>
      <ConfirmDialog
        open={userToRemove != null}
        title={t('admin.delete')}
        confirmLabel={t('admin.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doDelete}
        onCancel={() => setUserToRemove(null)}
      >
        {userToRemove && t('admin.deleteConfirm', { name: userToRemove.name })}
      </ConfirmDialog>
      <h1 className="text-2xl font-bold text-content mb-6">
        {t('admin.usersTitle')}
      </h1>

      {/* Role meanings must be at hand where they're assigned — otherwise you'd
          need them from memory or the code. */}
      <RolesReference />

      <form
        onSubmit={handleCreate}
        className="bg-surface rounded-xl shadow-sm border border-border-subtle p-4 mb-6 space-y-3"
      >
        <p className="text-sm font-medium text-content">{t('admin.createUser')}</p>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <input
            type="email" required value={newUser.email}
            onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
            aria-label={t('admin.colEmail')}
            placeholder={t('admin.colEmail')}
            className="px-2 py-1.5 border border-border-strong rounded text-sm"
          />
          <input
            type="text" required value={newUser.name}
            onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
            aria-label={nameLabel}
            placeholder={nameLabel}
            className="px-2 py-1.5 border border-border-strong rounded text-sm"
          />
          <input
            type="text" required minLength={12} value={newUser.password}
            onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
            aria-label={t('admin.tempPassword')}
            placeholder={t('admin.tempPassword')}
            className="px-2 py-1.5 border border-border-strong rounded text-sm"
          />
          <select
            aria-label={t('admin.colRole')}
            value={newUser.role}
            onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}
            className="px-2 py-1.5 border border-border-strong rounded text-sm"
          >
            {/* This is where a new account is decided — the description must be by
                the choice, not only in a reference you have to open separately. */}
            {grantableRoles.map((r) => (
              <option key={r} value={r}>
                {r} — {t(`role.${r}.short` as TranslationKey)}
              </option>
            ))}
          </select>
          <select
            aria-label={t('admin.colTeam')}
            value={newUser.teamId}
            onChange={(e) => setNewUser({ ...newUser, teamId: e.target.value })}
            className="px-2 py-1.5 border border-border-strong rounded text-sm"
          >
            <option value="">{t('admin.noTeam')}</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>{team.name}</option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit" disabled={creating}
            className="bg-brand-navy text-white px-3 py-1.5 rounded text-sm font-medium disabled:opacity-50"
          >
            {creating ? t('common.saving') : t('admin.createUser')}
          </button>
          <span className="text-xs text-content-muted">{t('admin.tempPasswordHint')}</span>
        </div>
        {created && (
          <p className="text-sm text-ok-content">{t('admin.created', { email: created })}</p>
        )}
        {error && <p className="text-sm text-danger-content">{error}</p>}
      </form>

      {/* Szybkie filtrowanie po nazwie/e-mailu. */}
      <div className="flex items-center gap-3 mb-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('admin.searchUsers', { label: nameLabel })}
          aria-label={t('admin.searchUsers', { label: nameLabel })}
          className="w-full max-w-sm px-3 py-1.5 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        {query && (
          <span className="text-xs text-content-muted whitespace-nowrap" aria-live="polite">
            {t('admin.foundOf', { n: fmt(total), total: fmt(totalAll ?? total) })}
          </span>
        )}
        <label className="ml-auto flex items-center gap-2 text-xs text-content-muted whitespace-nowrap">
          {t('admin.perPage')}
          <select
            value={pageSize}
            onChange={(e) => changePageSize(e.target.value as PageSize)}
            className="px-2 py-1 border border-border-strong rounded-lg text-sm bg-surface text-content"
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>{s === 'all' ? t('admin.perPageAll') : s}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="bg-surface rounded-xl shadow-sm border border-border-subtle overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-surface-raised border-b border-border-subtle">
            <tr>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{nameLabel}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colEmail')}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colRole')}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colTeam')}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('devices.colStatus')}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colLastLogin')}</th>
              <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colActions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {users.map((user) => (
              <tr key={user.id} className="hover:bg-surface-raised">
                <td className="px-4 py-3 font-medium text-content">
                  {user.name}
                </td>
                <td className="px-4 py-3 text-content-muted">{user.email}</td>
                <td className="px-4 py-3">
                  {/*
                    Description right by the choice, not only in the reference at
                    the top. The role is assigned in this row, so you need to know
                    what you're picking here — otherwise "viewer" looks like a full
                    account until someone tries to take a phone.

                    The description also goes in the option labels, since the
                    expanded list is the only moment you see all roles at once.
                  */}
                  {isProtected(user.role) ? (
                    <span className="text-xs font-medium text-content">{user.role}</span>
                  ) : (
                  <select
                    aria-label={t('admin.roleOf', { name: user.name })}
                    value={user.role}
                    onChange={(e) => handleRoleChange(user.id, e.target.value)}
                    title={t(`role.${user.role}.description` as TranslationKey)}
                    className="text-xs border border-border-strong rounded px-2 py-1"
                  >
                    {grantableRoles.map((r) => (
                      <option key={r} value={r}>
                        {r} — {t(`role.${r}.short` as TranslationKey)}
                      </option>
                    ))}
                  </select>
                  )}
                  <span className="block text-[11px] text-content-faint mt-0.5">
                    {t(`role.${user.role}.short` as TranslationKey)}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <select
                    aria-label={t('admin.teamOf', { name: user.name })}
                    value={user.teamId || ''}
                    disabled={isProtected(user.role)}
                    onChange={(e) => handleTeamChange(user.id, e.target.value)}
                    className="text-xs border border-border-strong rounded px-2 py-1"
                  >
                    <option value="">{t('admin.noTeam')}</option>
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>{team.name}</option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`text-xs px-2 py-1 rounded-full ${
                      user.isActive
                        ? 'bg-ok-surface text-ok-content'
                        : 'bg-danger-surface text-danger-content'
                    }`}
                  >
                    {user.isActive ? t('admin.active') : t('admin.inactive')}
                  </span>
                </td>
                <td className="px-4 py-3 text-content-muted text-xs">
                  {user.lastLoginAt
                    ? new Date(user.lastLoginAt).toLocaleString()
                    : t('admin.never')}
                </td>
                <td className="px-4 py-3 text-right">
                  {isProtected(user.role) ? (
                    <span className="text-xs text-content-faint">{t('admin.superProtected')}</span>
                  ) : (<>
                  {/*
                    The adjacent column shows state with a green/red badge. An
                    action in the same colors read like a second, inverted status:
                    an active user had a green badge and red text. The button has a
                    border, and red is reserved only for the action that revokes
                    access.
                  */}
                  <RowAction
                    tone={user.isActive ? 'danger' : 'default'}
                    onClick={() => handleToggleActive(user.id, user.isActive)}
                  >
                    {user.isActive ? t('admin.deactivate') : t('admin.activate')}
                  </RowAction>
                  <RowAction
                    onClick={() => {
                      setGrantsFor({ id: user.id, name: user.name });
                      setNewPassword('');
                    }}
                  >
                    {t('admin.setPassword')}
                  </RowAction>
                  <RowAction onClick={() => handleGenerateResetCode(user.id, user.name)}>
                    {t('admin.resetCode')}
                  </RowAction>
                  <RowAction tone="danger" onClick={() => handleDelete(user.id, user.name)}>
                    {t('admin.delete')}
                  </RowAction>
                  </>)}
                </td>
              </tr>
            ))}
            {query && users.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-content-muted">
                  {t('admin.noMatches')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {total > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-3 text-xs text-content-muted">
          <span>{t('admin.showingRange', { from: fmt(firstShown), to: fmt(lastShown), total: fmt(total) })}</span>
          {pageCount > 1 && (
            <nav aria-label={t('admin.pagination')} className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPage(page - 1)}
                disabled={page <= 1}
                aria-label={t('admin.prevPage')}
                className="px-2 py-1 rounded-lg border border-border-strong text-content disabled:opacity-40"
              >
                ‹
              </button>
              {pageNumbers(page, pageCount).map((p, i) =>
                p === null ? (
                  <span key={`gap-${i}`} className="px-1">…</span>
                ) : (
                  <button
                    type="button"
                    key={p}
                    onClick={() => setPage(p)}
                    aria-current={p === page ? 'page' : undefined}
                    aria-label={t('admin.pageN', { n: p })}
                    className={`min-w-8 px-2 py-1 rounded-lg border ${p === page ? 'border-brand-navy bg-brand-navy text-white font-semibold' : 'border-border-strong text-content hover:bg-surface-raised'}`}
                  >
                    {p}
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setPage(page + 1)}
                disabled={page >= pageCount}
                aria-label={t('admin.nextPage')}
                className="px-2 py-1 rounded-lg border border-border-strong text-content disabled:opacity-40"
              >
                ›
              </button>
            </nav>
          )}
        </div>
      )}

      {resetCode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setResetCode(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('admin.resetCodeTitle', { name: resetCode.name })}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-border-subtle bg-surface p-5 shadow-2xl space-y-3"
          >
            <h2 className="text-base font-bold text-content">
              {t('admin.resetCodeTitle', { name: resetCode.name })}
            </h2>
            <p className="text-sm text-content-muted">{t('admin.resetCodeHint')}</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-3 py-2 rounded-lg bg-surface-raised font-mono text-sm break-all select-all">
                {resetCode.code}
              </code>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(resetCode.code)}
                className="shrink-0 px-3 py-2 rounded-lg bg-surface-raised text-content text-sm"
              >
                {t('admin.resetCodeCopy')}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setResetCode(null)}
              className="w-full bg-brand-navy text-white py-2 rounded-lg text-sm font-medium"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      )}

      {grantsFor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setGrantsFor(null)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={t('admin.setPasswordTitle', { name: grantsFor.name })}
            onSubmit={handleSetPassword}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-border-subtle bg-surface p-5 shadow-2xl space-y-3"
          >
            <h2 className="text-base font-bold text-content">
              {t('admin.setPasswordTitle', { name: grantsFor.name })}
            </h2>
            <p className="text-sm text-content-muted">{t('admin.setPasswordHint')}</p>
            <input
              // Shown in clear, not dots: this password has to be dictated to the
              // person anyway, and a masked field turns a typo into a guessing game.
              type="text"
              autoFocus
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGrantsFor(null)}
                className="px-3 py-1.5 text-sm text-content-muted hover:text-content"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-brand-navy px-3 py-1.5 text-sm font-medium text-white"
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
