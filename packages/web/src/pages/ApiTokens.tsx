import { useState, useEffect } from 'react';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { tokenApi, type ApiToken } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';

/**
 * API tokens — the entry point for scripts and CI.
 *
 * The whole page is built around one fact: the secret is shown ONLY ONCE. The
 * database stores only its hash, so nobody can read it later. Hence the panel after
 * creation stands out, has a copy button, and disappears only on a deliberate
 * confirmation — not on the first click elsewhere.
 */

const EXPIRY_OPTIONS = [7, 30, 90, 365];

export default function ApiTokens() {
  const t = useT();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** Freshly issued secret; held in state only until the user confirms saving it. */
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** Token awaiting revocation confirmation (null = dialog closed). */
  const [tokenToRevoke, setTokenToRevoke] = useState<ApiToken | null>(null);

  useEffect(() => {
    loadTokens();
  }, []);

  async function loadTokens() {
    try {
      const data = await tokenApi.list();
      setTokens(data.tokens);
    } catch {
      setError(t('tokens.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;

    setSaving(true);
    setError(null);
    try {
      const created = await tokenApi.create(title.trim(), expiresInDays);
      setFreshToken(created.token);
      setCopied(false);
      setTitle('');
      await loadTokens();
    } catch (err: any) {
      setError(err?.message ?? t('tokens.createFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleCopy() {
    if (!freshToken) return;
    try {
      await navigator.clipboard.writeText(freshToken);
      setCopied(true);
    } catch {
      // The clipboard can be unavailable outside HTTPS — we tell the user what to do instead.
      setError(t('tokens.copyFailed'));
    }
  }

  function handleRevoke(token: ApiToken) {
    setTokenToRevoke(token);
  }
  async function doRevoke() {
    const token = tokenToRevoke;
    if (!token) return;
    setTokenToRevoke(null);
    try {
      await tokenApi.revoke(token.id);
      await loadTokens();
    } catch {
      setError(t('tokens.revokeFailed'));
    }
  }

  const fmtDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString() : t('tokens.never');

  const isExpired = (token: ApiToken) =>
    token.expiresAt !== null && new Date(token.expiresAt) < new Date();

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <ConfirmDialog
        open={tokenToRevoke != null}
        title={t('tokens.revoke')}
        confirmLabel={t('tokens.revoke')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doRevoke}
        onCancel={() => setTokenToRevoke(null)}
      >
        {tokenToRevoke && t('tokens.confirmRevoke', { name: tokenToRevoke.title })}
      </ConfirmDialog>
      <div>
        <h1 className="text-2xl font-bold text-content">{t('tokens.title')}</h1>
        <p className="text-sm text-content-muted mt-1">{t('tokens.subtitle')}</p>
      </div>

      {/* Fresh-secret panel — intentionally in your face, since there won't be a second chance. */}
      {freshToken && (
        <div className="bg-warn-surface border-2 border-warn-border rounded-lg p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-warn-content">
              {t('tokens.secretHeading')}
            </h2>
            <p className="text-xs text-warn-content mt-1">{t('tokens.secretWarning')}</p>
          </div>

          <div className="flex gap-2">
            <code className="flex-1 bg-surface border border-border-strong rounded px-3 py-2 font-mono text-xs break-all select-all">
              {freshToken}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              className="bg-brand-navy text-white px-3 py-2 rounded text-xs whitespace-nowrap"
            >
              {copied ? t('tokens.copied') : t('tokens.copy')}
            </button>
          </div>

          <div>
            <p className="text-xs font-medium text-warn-content">
              {t('tokens.usageHeading')}
            </p>
            <p className="text-[11px] text-warn-content mb-1">{t('tokens.usageHint')}</p>
            <pre className="bg-gray-900 text-green-400 text-[10px] leading-relaxed p-2 rounded overflow-x-auto">
{`curl -H "Authorization: Bearer ${freshToken}" \\
  ${window.location.origin}/api/v1/devices`}
            </pre>
          </div>

          <button
            type="button"
            onClick={() => setFreshToken(null)}
            className="text-xs text-warn-content underline"
          >
            {t('tokens.dismiss')}
          </button>
        </div>
      )}

      <form onSubmit={handleCreate} className="bg-surface rounded-lg shadow p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label htmlFor="token-1" className="block text-sm font-medium text-content mb-1">
              {t('tokens.name')}
            </label>
            <input
              id="token-1"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('tokens.namePlaceholder')}
              className="w-full border border-border-strong rounded px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="token-2" className="block text-sm font-medium text-content mb-1">
              {t('tokens.expiry')}
            </label>
            <select
              id="token-2"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Number(e.target.value))}
              className="w-full border border-border-strong rounded px-3 py-2 text-sm"
            >
              {EXPIRY_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {t('tokens.days', { count: days })}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && (
          <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !title.trim()}
          className="bg-brand-navy text-white px-4 py-2 rounded text-sm disabled:opacity-50"
        >
          {saving ? t('common.saving') : t('tokens.create')}
        </button>
      </form>

      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {loading ? (
          <div className="p-4 text-sm text-content-muted">{t('common.loading')}</div>
        ) : tokens.length === 0 ? (
          <div className="p-4 text-sm text-content-muted">{t('tokens.empty')}</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-surface-raised text-left text-xs uppercase text-content-muted">
              <tr>
                <th className="px-4 py-2">{t('tokens.name')}</th>
                <th className="px-4 py-2">{t('tokens.lastUsed')}</th>
                <th className="px-4 py-2">{t('tokens.expires')}</th>
                <th className="px-4 py-2">{t('tokens.created')}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => (
                <tr key={token.id} className="border-t border-border-subtle">
                  <td className="px-4 py-2 text-content">{token.title}</td>
                  <td className="px-4 py-2 text-content-muted">
                    {fmtDate(token.lastUsedAt)}
                  </td>
                  <td
                    className={`px-4 py-2 ${
                      isExpired(token) ? 'text-danger-content' : 'text-content-muted'
                    }`}
                  >
                    {isExpired(token) ? t('tokens.expired') : fmtDate(token.expiresAt)}
                  </td>
                  <td className="px-4 py-2 text-content-muted">
                    {fmtDate(token.createdAt)}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <RowAction tone="danger" onClick={() => handleRevoke(token)}>
                      {t('tokens.revoke')}
                    </RowAction>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
