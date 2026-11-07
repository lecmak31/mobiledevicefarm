import { useState } from 'react';
import { useAuth } from '../lib/auth-context.js';
import { auth } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import Announcement from '../components/layout/Announcement.js';
import { usePublicInfo, describeVersion } from '../lib/public-info.js';
import { describeFormError } from '../lib/form-error.js';
import PasswordInput from '../components/PasswordInput.js';

export default function Login() {
  const info = usePublicInfo();
  const { login } = useAuth();
  const t = useT();
  /**
   * One screen, two actions.
   *
   * Signup on a separate page would mean that someone given only the farm's address
   * must first guess there's another page somewhere. Here one click on the link
   * under the form is enough.
   */
  const [isRegister, setIsRegister] = useState(false);
  const [nameOrEmail, setNameOrEmail] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  /**
   * Password entered a second time — only at signup.
   *
   * Without it, a typo in the single field creates an account with a password
   * nobody knows. The user won't notice, since we let them straight in after
   * signup — they'd only find out at the next login, and the farm has no password
   * recovery. All that's left then is asking an admin to delete the account and
   * signing up again.
   */
  const [repeated, setRepeated] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Password reset via a one-time code. The code arrives by email (when the farm
  // has mail configured) or an admin issues it out of band.
  const [reset, setReset] = useState(false);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordRepeat, setNewPasswordRepeat] = useState('');
  const [message, setMessage] = useState('');
  // Self-service emailing of the code (a separate field, because the identifier
  // below also accepts a bare name, and we only send the code to an address).
  const [resetEmail, setResetEmail] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [codeSent, setCodeSent] = useState('');
  const resetMismatch = reset && newPasswordRepeat.length > 0 && newPasswordRepeat !== newPassword;

  // We only mention a mismatch once there's something to compare — otherwise the
  // red text would appear after the first character typed.
  const mismatched = isRegister && repeated.length > 0 && repeated !== password;

  // You log in with the name, so it can't contain spaces. We say so outright
  // instead of leaving the native validation's vague "match the format" message.
  const nameWithSpace = isRegister && /\s/.test(name);

  // Label for the identifier field: an admin can set it in the farm settings (it
  // arrives in the public data). Empty = built-in "Name".
  const nameLabel = info?.identifierLabel?.trim() || t('login.name');

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await auth.resetPassword(nameOrEmail, code.trim(), newPassword);
      // Back to login with a confirmation — they just set the password themselves.
      setMessage(t('login.resetDone'));
      setReset(false);
      setCode('');
      setNewPassword('');
      setNewPasswordRepeat('');
      setPassword('');
    } catch (err: unknown) {
      setError(describeFormError(err, t, {
        login: t('login.identifierWith', { name: nameLabel }),
        code: t('login.resetCode'),
        newPassword: t('login.newPassword'),
      }, t('login.resetFailed')));
    } finally {
      setLoading(false);
    }
  };

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setCodeSent('');
    setSendingCode(true);
    try {
      await auth.forgotPassword(resetEmail.trim());
      // The response is deliberately uniform — it doesn't reveal whether the address has an account.
      setCodeSent(t('login.resetEmailSent'));
    } catch (err: unknown) {
      setError(describeFormError(err, t, { email: t('login.email') }, t('login.resetFailed')));
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (isRegister) {
        await auth.signup({ email, name: name, password });
        // Let them straight in: the person signing up just set the password
        // themselves, so asking them to log in right after with the same password
        // is a meaningless step.
        await login(name, password);
      } else {
        await login(nameOrEmail, password);
      }
    } catch (err: unknown) {
      setError(describeFormError(err, t, {
        login: t('login.identifierWith', { name: nameLabel }),
        email: t('login.email'),
        name: nameLabel,
        password: t('login.password'),
      }, t(isRegister ? 'login.signupFailed' : 'login.failed')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-brand-surface flex items-center justify-center font-sans">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <h1 className="font-display text-4xl font-extrabold text-brand-content tracking-tight">
            Mobile<span className="text-accent-content">Device</span>Farm
          </h1>
          <p className="text-brand-content/60 mt-2">
            {t('login.subtitle')}
          </p>
        </div>

        <Announcement info={info} variant="karta" />

        {!reset && (
        <form
          onSubmit={handleSubmit}
          className="bg-surface rounded-xl shadow-2xl p-8 space-y-5"
        >
          <h2 className="text-xl font-semibold text-content">
            {t(isRegister ? 'login.signupTitle' : 'login.title')}
          </h2>

          {message && (
            <div role="status" className="bg-ok-surface text-ok-content px-4 py-3 rounded-lg text-sm">
              {message}
            </div>
          )}

          {error && (
            <div role="alert" className="whitespace-pre-line bg-danger-surface text-danger-content px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          <div>
            {/*
              `htmlFor` with `id` ties the label to the field: a screen reader can
              then announce it, and clicking the text focuses the field. Without it
              the label is just text next to the input.
            */}
            <label htmlFor="login-email" className="block text-sm font-medium text-content mb-1">
              {isRegister ? t('login.email') : t('login.identifierWith', { name: nameLabel })}
            </label>
            <input
              id="login-email"
              // On login the field also accepts a name, so `type="email"` would
              // make the browser reject valid input.
              type={isRegister ? 'email' : 'text'}
              value={isRegister ? email : nameOrEmail}
              onChange={(e) =>
                isRegister ? setEmail(e.target.value) : setNameOrEmail(e.target.value)
              }
              required
              autoComplete={isRegister ? 'email' : 'username'}
              className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
              placeholder={isRegister ? 'name@example.com' : t('login.identifierHint')}
            />
          </div>

          {isRegister && (
            <div>
              <label htmlFor="login-name" className="block text-sm font-medium text-content mb-1">
                {nameLabel}
              </label>
              <input
                id="login-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                maxLength={64}
                pattern="[a-zA-Z0-9._-]+"
                autoComplete="username"
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                placeholder={t('login.nameHint', { label: nameLabel })}
              />
              {nameWithSpace && (
                <p className="mt-1 text-xs text-danger-content">{t('login.nameNoSpaces', { label: nameLabel })}</p>
              )}
            </div>
          )}

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-content mb-1">
              {t('login.password')}
            </label>
            <PasswordInput
              id="login-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              // Login accepts older, shorter passwords; a new one needs the full policy.
              minLength={isRegister ? 12 : 8}
              className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
              placeholder="••••••••"
            />
            {isRegister && (
              <p className="mt-1 text-xs text-content-faint">{t('login.passwordPolicy')}</p>
            )}
          </div>

          {isRegister && (
            <div>
              <label
                htmlFor="login-password-repeat"
                className="block text-sm font-medium text-content mb-1"
              >
                {t('login.repeatPassword')}
              </label>
              <PasswordInput
                id="login-password-repeat"
                value={repeated}
                onChange={(e) => setRepeated(e.target.value)}
                required
                minLength={12}
                autoComplete="new-password"
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                placeholder="••••••••"
              />
              {mismatched && (
                <p className="mt-1 text-xs text-danger-content">{t('password.mismatch')}</p>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || (isRegister && (mismatched || nameWithSpace || repeated.length === 0))}
            className="w-full bg-brand-navy hover:bg-brand-navy-light text-white font-medium py-2.5 rounded-lg transition-colors disabled:opacity-50"
          >
            {loading
              ? t('login.submitting')
              : t(isRegister ? 'login.signupSubmit' : 'login.submit')}
          </button>

          {/*
            The link disappears when an admin has closed signup — no point offering
            something that ends in refusal. The refusal itself lives in the signup
            route, since a hidden button is not a safeguard.

            Until we know the server's answer there's no link either: better to show
            it a moment later than to flash it and take it away.
          */}
          {(info?.signupOpen || isRegister) && (
            <button
              type="button"
              onClick={() => {
                setIsRegister(!isRegister);
                setError('');
              }}
              className="w-full text-sm text-content-muted hover:text-content transition-colors"
            >
              {t(isRegister ? 'login.haveAccount' : 'login.noAccount')}
            </button>
          )}
          {!isRegister && (
            <button
              type="button"
              onClick={() => {
                setReset(true);
                setError('');
                setMessage('');
                setCodeSent('');
                // If the login field already holds an address, carry it over to the send form.
                setResetEmail(nameOrEmail.includes('@') ? nameOrEmail : '');
              }}
              className="w-full text-sm text-content-muted hover:text-content transition-colors"
            >
              {t('login.forgotPassword')}
            </button>
          )}
        </form>
        )}

        {reset && (
          <div className="space-y-4">
            {/*
              A separate card for emailing the code — shown only when the farm has
              mail configured (`resetEmailem`). Without mail, the admin-issued code
              path in the card below remains.
            */}
            {info?.emailResetEnabled && (
              <form onSubmit={handleSendCode} className="bg-surface rounded-xl shadow-2xl p-8 space-y-4">
                <p className="text-xs text-content-muted">{t('login.resetEmailHint')}</p>
                {codeSent && (
                  <div role="status" className="bg-ok-surface text-ok-content px-4 py-3 rounded-lg text-sm">
                    {codeSent}
                  </div>
                )}
                <div>
                  <label htmlFor="reset-email" className="block text-sm font-medium text-content mb-1">
                    {t('login.email')}
                  </label>
                  <input
                    id="reset-email" type="email" value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)} required autoComplete="email"
                    className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                    placeholder="name@example.com"
                  />
                </div>
                <button
                  type="submit"
                  disabled={sendingCode || resetEmail.trim().length === 0}
                  className="w-full bg-surface-raised hover:opacity-90 text-content font-medium py-2.5 rounded-lg border border-border-strong transition-colors disabled:opacity-50"
                >
                  {sendingCode ? t('login.resetEmailSending') : t('login.resetEmailSend')}
                </button>
              </form>
            )}

          <form onSubmit={handleReset} className="bg-surface rounded-xl shadow-2xl p-8 space-y-5">
            <h2 className="text-xl font-semibold text-content">{t('login.resetTitle')}</h2>
            <p className="text-xs text-content-muted">{t('login.resetHint')}</p>

            {error && (
              <div role="alert" className="whitespace-pre-line bg-danger-surface text-danger-content px-4 py-3 rounded-lg text-sm">
                {error}
              </div>
            )}

            <div>
              <label htmlFor="reset-login" className="block text-sm font-medium text-content mb-1">
                {t('login.identifierWith', { name: nameLabel })}
              </label>
              <input
                id="reset-login" type="text" value={nameOrEmail}
                onChange={(e) => setNameOrEmail(e.target.value)} required autoComplete="username"
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                placeholder={t('login.identifierHint')}
              />
            </div>

            <div>
              <label htmlFor="reset-code" className="block text-sm font-medium text-content mb-1">
                {t('login.resetCode')}
              </label>
              <input
                id="reset-code" type="text" value={code}
                onChange={(e) => setCode(e.target.value)} required
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent font-mono"
                placeholder={t('login.resetCodeHint')}
              />
            </div>

            <div>
              <label htmlFor="reset-new" className="block text-sm font-medium text-content mb-1">
                {t('login.newPassword')}
              </label>
              <PasswordInput
                id="reset-new" value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
                required minLength={12} autoComplete="new-password"
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                placeholder="••••••••"
              />
            </div>

            <div>
              <label htmlFor="reset-new-rep" className="block text-sm font-medium text-content mb-1">
                {t('login.repeatPassword')}
              </label>
              <PasswordInput
                id="reset-new-rep" value={newPasswordRepeat} onChange={(e) => setNewPasswordRepeat(e.target.value)}
                required minLength={12} autoComplete="new-password"
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
                placeholder="••••••••"
              />
              {resetMismatch && (
                <p className="mt-1 text-xs text-danger-content">{t('password.mismatch')}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading || resetMismatch || newPasswordRepeat.length === 0}
              className="w-full bg-brand-navy hover:bg-brand-navy-light text-white font-medium py-2.5 rounded-lg transition-colors disabled:opacity-50"
            >
              {loading ? t('login.submitting') : t('login.resetSubmit')}
            </button>
            <button
              type="button"
              onClick={() => { setReset(false); setError(''); setCodeSent(''); }}
              className="w-full text-sm text-content-muted hover:text-content transition-colors"
            >
              {t('login.backToLogin')}
            </button>
          </form>
          </div>
        )}

        {/*
          Version below the form, not above it: not what you come here for, but at
          hand when you need to quote it in a report. Commit short hash and build
          time in the tooltip, to avoid cluttering the login screen with three numbers.
        */}
        {info && (
          <p
            className="mt-6 text-center text-xs text-brand-content/50"
            title={describeVersion(info)}
          >
            {t('common.version', { version: info.version })}
          </p>
        )}
      </div>
    </div>
  );
}
