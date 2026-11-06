import { useState, useEffect } from 'react';
import { adbKeyApi } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';

interface AdbKey {
  id: string;
  title: string | null;
  fingerprint: string;
  createdAt: string;
}

/**
 * Managing your own ADB keys.
 *
 * Without a registered key, remote ADB refuses to start — the bridge only admits
 * the keys of the person holding the device. So this page is the first step before
 * anyone uses `adb connect`.
 */
export default function AdbKeys() {
  const t = useT();
  const [keys, setKeys] = useState<AdbKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [publicKey, setPublicKey] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Key awaiting delete confirmation (null = dialog closed). */
  const [keyToRemove, setKeyToRemove] = useState<{ id: string; fingerprint: string } | null>(null);

  useEffect(() => {
    loadKeys();
  }, []);

  async function loadKeys() {
    try {
      const data = await adbKeyApi.list();
      setKeys(data.keys);
    } catch {
      setError(t('adbKeys.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!publicKey.trim()) return;

    setSaving(true);
    setError(null);
    try {
      await adbKeyApi.add(publicKey.trim(), title.trim() || undefined);
      setPublicKey('');
      setTitle('');
      await loadKeys();
    } catch (err: any) {
      setError(err?.message ?? t('adbKeys.addFailed'));
    } finally {
      setSaving(false);
    }
  }

  function handleRemove(id: string, fingerprint: string) {
    setKeyToRemove({ id, fingerprint });
  }
  async function doRemove() {
    if (!keyToRemove) return;
    const { id } = keyToRemove;
    setKeyToRemove(null);
    try {
      await adbKeyApi.remove(id);
      await loadKeys();
    } catch {
      setError(t('adbKeys.removeFailed'));
    }
  }

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <ConfirmDialog
        open={keyToRemove != null}
        title={t('adbKeys.remove')}
        confirmLabel={t('adbKeys.remove')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doRemove}
        onCancel={() => setKeyToRemove(null)}
      >
        {keyToRemove && t('adbKeys.confirmRemove', { fingerprint: keyToRemove.fingerprint })}
      </ConfirmDialog>
      <div>
        <h1 className="text-2xl font-bold text-content">{t('adbKeys.title')}</h1>
        <p className="text-sm text-content-muted mt-1">
          {t('adbKeys.subtitle', { file: '~/.android/adbkey.pub' })}
        </p>
      </div>

      <form onSubmit={handleAdd} className="bg-surface rounded-lg shadow p-4 space-y-3">
        <div>
          <label htmlFor="adb-1" className="block text-sm font-medium text-content mb-1">
            {t('adbKeys.publicKey')}
          </label>
          <textarea
              id="adb-1"
            value={publicKey}
            onChange={(e) => setPublicKey(e.target.value)}
            rows={3}
            placeholder="QAAAA... user@host"
            className="w-full border border-border-strong rounded px-3 py-2 font-mono text-xs"
          />
          <p className="text-xs text-content-muted mt-1">
            {t('adbKeys.hint', {
              command: 'cat ~/.android/adbkey.pub',
              private: 'adbkey',
              ext: '.pub',
            })}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-content mb-1">
            {t('adbKeys.name')} ({t('common.optional')})
          </label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('adbKeys.namePlaceholder')}
            className="w-full border border-border-strong rounded px-3 py-2 text-sm"
          />
        </div>

        {error && (
          <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !publicKey.trim()}
          className="bg-brand-navy text-white px-4 py-2 rounded text-sm disabled:opacity-50"
        >
          {saving ? t('common.saving') : t('adbKeys.add')}
        </button>
      </form>

      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {loading ? (
          <div className="p-4 text-sm text-content-muted">{t('common.loading')}</div>
        ) : keys.length === 0 ? (
          <div className="p-4 text-sm text-content-muted">{t('adbKeys.empty')}</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-surface-raised text-left text-xs uppercase text-content-muted">
              <tr>
                <th className="px-4 py-2">{t('adbKeys.name')}</th>
                <th className="px-4 py-2">{t('adbKeys.fingerprint')}</th>
                <th className="px-4 py-2">{t('adbKeys.added')}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className="border-t border-border-subtle">
                  <td className="px-4 py-2">{k.title ?? t('common.none')}</td>
                  <td className="px-4 py-2 font-mono text-xs">{k.fingerprint}</td>
                  <td className="px-4 py-2 text-content-muted">
                    {new Date(k.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <RowAction tone="danger" onClick={() => handleRemove(k.id, k.fingerprint)}>
                      {t('common.remove')}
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
