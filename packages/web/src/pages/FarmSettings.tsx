import { useState, useEffect } from 'react';
import { useAuth } from '../lib/auth-context.js';
import { useSettings, type SettingValue } from '../lib/settings-context.js';
import { useT } from '../lib/i18n/index.js';
import type { TranslationKey } from '../lib/i18n/index.js';
import { HIDEABLE_ITEMS } from '../components/layout/nav-items.js';

/**
 * Global farm settings.
 *
 * Changes are saved with an explicit button, not the moment a toggle flips: these
 * switches affect the whole farm, so an accidental click must not turn off log
 * collection for everyone.
 *
 * The page is visible to all, but fields are disabled for non-admins — better to
 * show how the farm is configured than to hide it and leave people guessing why
 * there are no logs.
 */
type Section =
  | 'announcement'
  | 'konta'
  | 'artefakty'
  | 'ostrzezenia'
  | 'sprzatanie'
  | 'interfejs';

/**
 * Settings split into tabs.
 *
 * The keys on each section aren't decoration: they tell us which tab holds an
 * unsaved change. Without them, switching tabs would look as if the change was
 * lost — when it's actually waiting for the shared save.
 */
const SECTIONS: { id: Section; labelKey: TranslationKey; keys: string[] }[] = [
  {
    id: 'announcement',
    labelKey: 'settings.tabAnnouncement',
    keys: ['announcement.enabled', 'announcement.text', 'announcement.level'],
  },
  {
    id: 'konta',
    labelKey: 'settings.tabAccounts',
    keys: ['auth.signup.enabled', 'auth.identifierLabel'],
  },
  {
    id: 'artefakty',
    labelKey: 'settings.tabArtifacts',
    keys: [
      'artifacts.logcat.enabled',
      'artifacts.crash.enabled',
      'artifacts.actions.enabled',
      'artifacts.actions.redactPasswords',
      'sms.reader.enabled',
      'artifacts.retentionDays',
      'recording.maxMinutes',
    ],
  },
  {
    id: 'ostrzezenia',
    labelKey: 'settings.tabAlerts',
    keys: [
      'alerts.enabled',
      'alerts.offlineMinutes',
      'alerts.batteryPercent',
      'alerts.temperatureC',
      'alerts.sessionHours',
    ],
  },
  { id: 'sprzatanie', labelKey: 'settings.tabCleanup', keys: ['cleanup.keepRunning', 'cleanup.keepInstalled'] },
  {
    id: 'interfejs',
    labelKey: 'settings.tabInterface',
    keys: ['nav.hidden', 'apps.pinned', 'apps.openUrlDefault'],
  },
];

const FIELD_LABEL: Record<string, TranslationKey> = {
  'announcement.enabled': 'settings.announcementEnabled',
  'announcement.text': 'settings.announcementText',
  'announcement.level': 'settings.announcementLevel',
  'auth.signup.enabled': 'settings.signupEnabled',
  'auth.identifierLabel': 'settings.identifierLabel',
  'artifacts.logcat.enabled': 'settings.logcatEnabled',
  'artifacts.crash.enabled': 'settings.crashEnabled',
  'artifacts.actions.enabled': 'settings.actionsEnabled',
  'artifacts.actions.redactPasswords': 'settings.redactPasswords',
  'sms.reader.enabled': 'settings.smsEnabled',
  'artifacts.retentionDays': 'settings.retentionDays',
  'recording.maxMinutes': 'settings.recordingMax',
  'alerts.enabled': 'settings.alertsEnabled',
  'alerts.offlineMinutes': 'settings.alertsOffline',
  'alerts.batteryPercent': 'settings.alertsBattery',
  'alerts.temperatureC': 'settings.alertsTemp',
  'alerts.sessionHours': 'settings.alertsSession',
  'cleanup.keepRunning': 'settings.keepRunning',
  'cleanup.keepInstalled': 'settings.keepInstalled',
  'nav.hidden': 'settings.tabsTitle',
  'apps.pinned': 'settings.pinnedApps',
  'apps.openUrlDefault': 'settings.openUrlDefault',
};

export default function FarmSettings() {
  const t = useT();
  const { user } = useAuth();
  const { settings, definitions, loading, save } = useSettings();
  const canEdit = user?.role === 'admin' || user?.role === 'super-admin';

  const [values, setValues] = useState<Record<string, SettingValue>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [section, setSection] = useState<Section>('announcement');

  // The context loads settings once; the form works on its own copy so unsaved
  // changes don't immediately rearrange the nav bar.
  useEffect(() => {
    if (!loading) setValues(settings);
  }, [loading, settings]);

  function change(key: string, value: SettingValue) {
    setValues((v) => ({ ...v, [key]: value }));
    setDirty(true);
    setNotice(null);
  }

  const hidden = Array.isArray(values['nav.hidden']) ? values['nav.hidden'] : [];

  function toggleTab(path: string, visible: boolean) {
    change(
      'nav.hidden',
      visible ? hidden.filter((p) => p !== path) : [...hidden, path]
    );
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      // Lists (packages, hidden tabs) may carry empty/whitespace lines from
      // editing — Enter and blank rows should behave like a normal textarea in the
      // field, so we clean them only here. Without this, a blank line reached the
      // server and validation rejected it as an "invalid package name".
      const toSave = Object.fromEntries(
        Object.entries(values).map(([k, v]) =>
          Array.isArray(v) ? [k, (v as string[]).map((s) => s.trim()).filter(Boolean)] : [k, v]
        )
      ) as Record<string, SettingValue>;
      // Only what changed: sending every key overwrote another admin's concurrent
      // change, pinned defaults as stored rows and filled the audit log with noise.
      const changes = Object.fromEntries(
        Object.entries(toSave).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(settings[k]))
      ) as Record<string, SettingValue>;
      if (Object.keys(changes).length > 0) await save(changes);
      setValues(toSave); // fields show the cleaned list after saving
      setDirty(false);
      setNotice(t('settings.saved'));
    } catch (err: any) {
      // The server lists problems as "<key>: reason" — name the fields, open the first one's tab.
      const keys: string[] = (Array.isArray(err?.body?.problems) ? err.body.problems : [])
        .map((p: unknown) => String(p).split(':')[0].trim())
        .filter((k: string) => k in FIELD_LABEL);
      const base = err?.message ?? t('settings.saveFailed');
      setError(keys.length ? `${base}: ${keys.map((k) => t(FIELD_LABEL[k])).join(', ')}` : base);
      const first = SECTIONS.find((sec) => keys.some((k) => sec.keys.includes(k)));
      if (first) setSection(first.id);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Whether this section has anything unsaved.
   *
   * We compare against the server copy, not a per-section flag: reverting a change
   * to its original value should clear the dot, since there's nothing left to save.
   */
  function changedIn(keys: string[]): boolean {
    return keys.some((k) => JSON.stringify(values[k]) !== JSON.stringify(settings[k]));
  }

  const retention = definitions['artifacts.retentionDays'];

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-content">{t('settings.globalTitle')}</h1>
        <p className="text-sm text-content-muted mt-1">
          {t('settings.globalSubtitle')}
        </p>
      </div>

      {loading ? (
        <div className="text-sm text-content-muted">{t('common.loading')}</div>
      ) : (
        <div className="space-y-4">
          {/*
            Tabs, because there got to be so many settings that one screen could no
            longer be taken in at a glance. The save stayed single and shared across
            all sections — switching tabs loses nothing, and a dot by the name shows
            which one holds an unsaved change.
          */}
          <div className="flex flex-wrap gap-1 border-b border-border-subtle">
            {SECTIONS.map(({ id, labelKey, keys }) => (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                  section === id
                    ? 'border-accent-content text-content'
                    : 'border-transparent text-content-muted hover:text-content'
                }`}
              >
                {t(labelKey)}
                {changedIn(keys) && (
                  <span
                    title={t('settings.unsavedHere')}
                    className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-warn-content align-middle"
                  />
                )}
              </button>
            ))}
          </div>

          <div className="bg-surface rounded-lg shadow p-4 space-y-5">
            {section === 'announcement' && (
              <>
          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['announcement.enabled'])}
                onChange={(e) => change('announcement.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.announcementEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.announcementHint')}
                </span>
              </span>
            </label>

            <textarea
              disabled={!canEdit}
              rows={3}
              maxLength={definitions['announcement.text']?.maxLength ?? 500}
              aria-label={t('settings.announcementText')}
              value={String(values['announcement.text'] ?? '')}
              onChange={(e) => change('announcement.text', e.target.value)}
              placeholder={t('settings.announcementPlaceholder')}
              className="mt-2 w-full border border-border-strong rounded px-2 py-1.5 text-sm"
            />

            <div className="mt-2 flex items-center gap-2">
              <label className="text-sm text-content-muted" htmlFor="announcement-level">
                {t('settings.announcementLevel')}
              </label>
              <select
                id="announcement-level"
                disabled={!canEdit}
                value={String(values['announcement.level'] ?? 'info')}
                onChange={(e) => change('announcement.level', e.target.value)}
                className="border border-border-strong rounded px-2 py-1.5 text-sm"
              >
                <option value="info">{t('settings.announcementInfo')}</option>
                <option value="warning">{t('settings.announcementWarning')}</option>
                <option value="critical">{t('settings.announcementCritical')}</option>
              </select>
            </div>
            <p className="text-xs text-content-muted mt-1">
              {t('settings.announcementLevelHint')}
            </p>
          </div>
              </>
            )}
            {section === 'konta' && (
              <>
          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={values['auth.signup.enabled'] !== false}
                onChange={(e) => change('auth.signup.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.signupEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.signupHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label
              htmlFor="auth-identifier-label"
              className="block text-sm font-medium text-content mb-1"
            >
              {t('settings.identifierLabel')}
            </label>
            <input
              id="auth-identifier-label"
              type="text"
              disabled={!canEdit}
              maxLength={definitions['auth.identifierLabel']?.maxLength ?? 40}
              value={String(values['auth.identifierLabel'] ?? '')}
              onChange={(e) => change('auth.identifierLabel', e.target.value)}
              placeholder={t('login.name')}
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm"
            />
            <p className="text-xs text-content-muted mt-1">
              {t('settings.identifierLabelHint')}
            </p>
          </div>
              </>
            )}
            {section === 'artefakty' && (
              <>
          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['artifacts.logcat.enabled'])}
                onChange={(e) => change('artifacts.logcat.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.logcatEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.logcatHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['artifacts.crash.enabled'])}
                onChange={(e) => change('artifacts.crash.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.crashEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.crashHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['artifacts.actions.enabled'])}
                onChange={(e) => change('artifacts.actions.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.actionsEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.actionsHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit || !values['artifacts.actions.enabled']}
                checked={Boolean(values['artifacts.actions.redactPasswords'])}
                onChange={(e) =>
                  change('artifacts.actions.redactPasswords', e.target.checked)
                }
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.redactPasswords')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.redactPasswordsHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['sms.reader.enabled'])}
                onChange={(e) => change('sms.reader.enabled', e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-content">
                  {t('settings.smsEnabled')}
                </span>
                <span className="block text-xs text-content-muted mt-0.5">
                  {t('settings.smsHint')}
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="block text-sm font-medium text-content mb-1">
              {t('settings.retentionDays')}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                disabled={!canEdit}
                min={retention?.min}
                max={retention?.max}
                aria-label={t('settings.retentionDays')}
                value={Number(values['artifacts.retentionDays'] ?? 14)}
                onChange={(e) =>
                  change('artifacts.retentionDays', Number(e.target.value))
                }
                className="w-24 border border-border-strong rounded px-2 py-1.5 text-sm"
              />
              <span className="text-sm text-content-muted">
                {t('settings.retentionUnit')}
              </span>
            </div>
            <p className="text-xs text-content-muted mt-1">
              {t('settings.retentionHint')}
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-content mb-1">
              {t('settings.recordingMax')}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                disabled={!canEdit}
                min={definitions['recording.maxMinutes']?.min}
                max={definitions['recording.maxMinutes']?.max}
                aria-label={t('settings.recordingMax')}
                value={Number(values['recording.maxMinutes'] ?? 3)}
                onChange={(e) =>
                  change('recording.maxMinutes', Number(e.target.value))
                }
                className="w-24 border border-border-strong rounded px-2 py-1.5 text-sm"
              />
              <span className="text-sm text-content-muted">
                {t('settings.recordingUnit')}
              </span>
            </div>
            <p className="text-xs text-content-muted mt-1">
              {t('settings.recordingHint')}
            </p>
          </div>
              </>
            )}
            {section === 'ostrzezenia' && (
              <>
          <div>
            <p className="text-sm font-medium text-content">
              {t('settings.alertsTitle')}
            </p>
            <p className="text-xs text-content-muted mt-0.5 mb-2">
              {t('settings.alertsHint')}
            </p>

            <label className="flex items-center gap-2 cursor-pointer text-sm text-content mb-3">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(values['alerts.enabled'])}
                onChange={(e) => change('alerts.enabled', e.target.checked)}
              />
              {t('settings.alertsEnabled')}
            </label>

            <div className="grid grid-cols-2 gap-3">
              {([
                ['alerts.offlineMinutes', 'settings.alertsOffline', 'settings.unitMinutes', 5],
                ['alerts.batteryPercent', 'settings.alertsBattery', 'settings.percent', 20],
                ['alerts.temperatureC', 'settings.alertsTemp', 'settings.degrees', 45],
                ['alerts.sessionHours', 'settings.alertsSession', 'settings.unitHours', 8],
              ] as const).map(([key, label, unit, fallback]) => (
                <label key={key} className="text-sm text-content">
                  <span className="block text-xs text-content-muted mb-1">
                    {t(label)}
                  </span>
                  <span className="flex items-center gap-2">
                    <input
                      type="number"
                      disabled={!canEdit || !values['alerts.enabled']}
                      min={definitions[key]?.min}
                      max={definitions[key]?.max}
                      value={Number(values[key] ?? fallback)}
                      onChange={(e) => change(key, Number(e.target.value))}
                      className="w-20 border border-border-strong rounded px-2 py-1.5 text-sm disabled:opacity-50"
                    />
                    <span className="text-xs text-content-muted">{t(unit)}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
              </>
            )}
            {section === 'sprzatanie' && (
              <>
          <div>
            <p className="text-sm font-medium text-content">
              {t('settings.cleanupTitle')}
            </p>
            <p className="text-xs text-content-muted mt-0.5 mb-2">
              {t('settings.cleanupHint')}
            </p>
            <label className="block text-xs text-content-muted mb-1">
              {t('settings.keepRunning')}
            </label>
            <textarea
              disabled={!canEdit}
              rows={3}
              // One name per line: the list is often pasted from team docs, and
              // package names never contain commas anyway.
              aria-label={t('settings.keepRunning')}
              value={(Array.isArray(values['cleanup.keepRunning'])
                ? values['cleanup.keepRunning']
                : []
              ).join('\n')}
              // Keep raw lines (no trim/filter) — otherwise Enter and blank lines
              // vanished on the fly and you couldn't move to a new row. Cleaning
              // happens on save (handleSave).
              onChange={(e) => change('cleanup.keepRunning', e.target.value.split('\n'))}
              placeholder={'com.firma.agent\ncom.example.terminal'}
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm font-mono disabled:opacity-50"
            />
            <p className="text-xs text-content-faint mt-1">
              {t('settings.keepRunningHint')}
            </p>
            <label className="block text-xs text-content-muted mb-1 mt-4">
              {t('settings.keepInstalled')}
            </label>
            <textarea
              disabled={!canEdit}
              rows={3}
              aria-label={t('settings.keepInstalled')}
              value={(Array.isArray(values['cleanup.keepInstalled'])
                ? values['cleanup.keepInstalled']
                : []
              ).join('\n')}
              onChange={(e) => change('cleanup.keepInstalled', e.target.value.split('\n'))}
              placeholder={'com.firma.apka\ncom.example.build'}
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm font-mono disabled:opacity-50"
            />
            <p className="text-xs text-content-faint mt-1">
              {t('settings.keepInstalledHint')}
            </p>
          </div>
              </>
            )}
            {section === 'interfejs' && (
              <>
          <div>
            <p className="text-sm font-medium text-content">
              {t('settings.tabsTitle')}
            </p>
            <p className="text-xs text-content-muted mt-0.5 mb-2">
              {t('settings.tabsHint')}
            </p>
            <div
              role="group"
              aria-label={t('settings.tabsTitle')}
              className="grid grid-cols-2 gap-y-1.5"
            >
              {HIDEABLE_ITEMS.map((item) => (
                <label
                  key={item.path}
                  className="flex items-center gap-2 cursor-pointer text-sm text-content"
                >
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={!hidden.includes(item.path)}
                    onChange={(e) => toggleTab(item.path, e.target.checked)}
                  />
                  {t(item.labelKey)}
                </label>
              ))}
            </div>
          </div>

          <div className="mt-6">
            <label htmlFor="apps-open-url" className="block text-sm font-medium text-content">
              {t('settings.openUrlDefault')}
            </label>
            <p className="text-xs text-content-muted mt-0.5 mb-2">
              {t('settings.openUrlDefaultHint')}
            </p>
            <input
              id="apps-open-url"
              type="url"
              disabled={!canEdit}
              maxLength={definitions['apps.openUrlDefault']?.maxLength ?? 2048}
              value={String(values['apps.openUrlDefault'] ?? '')}
              onChange={(e) => change('apps.openUrlDefault', e.target.value)}
              placeholder="https://appcenter.example.com/"
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm"
            />
          </div>

          <div className="mt-6">
            <label className="block text-sm font-medium text-content">
              {t('settings.pinnedApps')}
            </label>
            <p className="text-xs text-content-muted mt-0.5 mb-2">
              {t('settings.pinnedAppsHint')}
            </p>
            <textarea
              disabled={!canEdit}
              rows={3}
              // One name per line — like the cleanup lists. Empty/whitespace rows
              // are cleaned on save (handleSave).
              aria-label={t('settings.pinnedApps')}
              value={(Array.isArray(values['apps.pinned']) ? values['apps.pinned'] : []).join('\n')}
              onChange={(e) => change('apps.pinned', e.target.value.split('\n'))}
              placeholder={'com.example.bankingapp\ncom.example.corp'}
              className="w-full border border-border-strong rounded px-2 py-1.5 text-sm font-mono disabled:opacity-50"
            />
          </div>
              </>
            )}

          {notice && (
            <div className="text-sm text-ok-content bg-ok-surface border border-ok-border rounded px-3 py-2">
              {notice}
            </div>
          )}
          {error && (
            <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
              {error}
            </div>
          )}

          {canEdit ? (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !dirty}
              className="bg-brand-navy text-white px-4 py-2 rounded text-sm disabled:opacity-50"
            >
              {saving ? t('common.saving') : t('common.save')}
            </button>
          ) : (
            <p className="text-xs text-content-faint">{t('settings.readOnly')}</p>
          )}
          </div>
        </div>
      )}
    </div>
  );
}
