import { useState } from 'react';
import { USER_ROLES, ROLE_PERMISSIONS } from '@mdf/shared';
import { useT, type TranslationKey } from '../../lib/i18n/index.js';

/**
 * What each role can do.
 *
 * Role meanings used to live only in the code, so an admin assigning a role had to
 * know them from memory — with the real effect that a `viewer` account could see
 * phones but bounced off the first acquire attempt, and nobody knew why.
 *
 * The table is built DIRECTLY from `ROLE_PERMISSIONS`, the same map the server
 * checks: a hand-written second list would drift from reality on the first
 * permission change and would then be worse than none, lying with full conviction.
 *
 * Deliberately read-only — click-to-edit permissions are a new attack surface,
 * where a mistake gives no signal and silently opens access.
 */
export default function RolesReference() {
  const t = useT();
  const [openState, setOpenState] = useState(false);

  return (
    <div className="bg-surface rounded-xl border border-border-subtle mb-6">
      <button
        type="button"
        onClick={() => setOpenState((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-3 text-left"
      >
        <span>
          <span className="text-sm font-medium text-content">{t('admin.rolesTitle')}</span>
          <span className="block text-xs text-content-muted mt-0.5">
            {t('admin.rolesHint')}
          </span>
        </span>
        <span className="text-xs text-content-muted whitespace-nowrap ml-4">
          {openState ? t('admin.rolesHide') : t('admin.rolesShow')}
        </span>
      </button>

      {openState && (
        <div className="border-t border-border-subtle px-4 py-3 space-y-3">
          {USER_ROLES.map((role) => (
            <div key={role} className="text-sm">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xs bg-surface-raised text-content px-1.5 py-0.5 rounded">
                  {role}
                </span>
                <span className="text-content-muted text-xs">
                  {t(`role.${role}.description` as TranslationKey)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 mt-1">
                {ROLE_PERMISSIONS[role].map((permission) => (
                  <span
                    key={permission}
                    className="text-[11px] bg-info-surface text-info-content border border-info-border px-1.5 py-0.5 rounded"
                    title={permission}
                  >
                    {t(`perm.${permission}` as TranslationKey)}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
