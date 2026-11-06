import { useState } from 'react';
import { MIN_ADMIN_PASSWORD_LENGTH, OBVIOUS_PASSWORDS } from '@mdf/shared';
import { Navigate, useNavigate } from 'react-router';
import { useAuth } from '../lib/auth-context.js';
import { useT } from '../lib/i18n/index.js';
import { describeFormError } from '../lib/form-error.js';
import PasswordInput from '../components/PasswordInput.js';

const MIN_LENGTH = MIN_ADMIN_PASSWORD_LENGTH;

/**
 * Change password — including in forced mode.
 *
 * An account with the mustChangePassword flag gets a 403 from the API on
 * everything but this path, so the screen is deliberately outside the Layout:
 * navigation would lead to places where nothing would work anyway.
 */
export default function ChangePassword() {
  const { user, changePassword, logout } = useAuth();
  const navigate = useNavigate();
  const t = useT();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!user) return <Navigate to="/login" replace />;

  const forced = Boolean(user.mustChangePassword);
  const tooShort = newPassword.length > 0 && newPassword.length < MIN_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== newPassword;
  const samePassword = newPassword.length > 0 && newPassword === currentPassword;
  const obviousPassword = OBVIOUS_PASSWORDS.has(newPassword.toLowerCase());
  const newPasswordError = tooShort
    ? t('password.tooShort', { min: MIN_LENGTH })
    : samePassword
      ? t('password.mustDiffer')
      : obviousPassword
        ? t('password.tooObvious')
        : null;
  const canSubmit =
    currentPassword.length > 0 &&
    newPassword.length >= MIN_LENGTH &&
    confirm === newPassword &&
    !newPasswordError &&
    !saving;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await changePassword(currentPassword, newPassword);
      navigate('/', { replace: true });
    } catch (err: unknown) {
      setError(describeFormError(err, t, {
        currentPassword: t('password.current'),
        newPassword: t('password.new'),
      }, t('password.failed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-surface rounded-lg shadow p-6 space-y-4">
        <div>
          <h1 className="text-xl font-bold text-content">
            {forced ? t('password.titleForced') : t('password.title')}
          </h1>
          {forced && (
            <p className="text-sm text-content-muted mt-1">
              {t('password.forcedExplanation')}
            </p>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="haslo-1" className="block text-sm font-medium text-content mb-1">
              {t('password.current')}
            </label>
            <PasswordInput
              id="haslo-1"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => { setCurrentPassword(e.target.value); setError(null); }}
              className="w-full border border-border-strong rounded px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="haslo-2" className="block text-sm font-medium text-content mb-1">
              {t('password.new')}
            </label>
            <PasswordInput
              id="haslo-2"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => { setNewPassword(e.target.value); setError(null); }}
              aria-invalid={Boolean(newPasswordError)}
              aria-describedby="haslo-2-opis"
              className="w-full border border-border-strong rounded px-3 py-2 text-sm"
            />
            <p
              id="haslo-2-opis"
              className={`text-xs mt-1 ${
                newPasswordError ? 'text-danger-content' : 'text-content-muted'
              }`}
            >
              {newPasswordError ?? t('password.rule', { min: MIN_LENGTH })}
            </p>
          </div>

          <div>
            <label htmlFor="haslo-3" className="block text-sm font-medium text-content mb-1">
              {t('password.repeat')}
            </label>
            <PasswordInput
              id="haslo-3"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => { setConfirm(e.target.value); setError(null); }}
              aria-invalid={mismatch}
              aria-describedby={mismatch ? 'haslo-3-opis' : undefined}
              className="w-full border border-border-strong rounded px-3 py-2 text-sm"
            />
            {mismatch && (
              <p id="haslo-3-opis" className="text-xs text-danger-content mt-1">
                {t('password.mismatch')}
              </p>
            )}
          </div>

          {error && (
            <div role="alert" className="whitespace-pre-line text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={!canSubmit}
            className="w-full bg-brand-navy text-white px-4 py-2 rounded text-sm disabled:opacity-50"
          >
            {saving ? t('common.saving') : t('password.submit')}
          </button>
        </form>

        <button
          onClick={() => logout()}
          className="w-full text-xs text-content-muted hover:underline"
        >
          {t('nav.logout')}
        </button>
      </div>
    </div>
  );
}
