import { useEffect, useState } from 'react';
import { publicApi, type PublicInfo } from './api.js';

/**
 * Farm version and announcement, shared by the login screen and the post-login bar.
 *
 * Read once on screen entry — the maintenance announcement changes only every few
 * weeks, so polling would cost without benefit. No response leaves it `null` and
 * shows nothing: the login screen must work even if this one route fails (you can
 * log in without the version, not without the form).
 */
/** Fired after farm settings are saved — the announcement or labels may have changed. */
export const PUBLIC_INFO_STALE = 'mdf:public-info-stale';

export function usePublicInfo(): PublicInfo | null {
  const [info, setInfo] = useState<PublicInfo | null>(null);

  useEffect(() => {
    let current = true;
    const load = () =>
      publicApi
        .info()
        .then((data) => {
          if (current) setInfo(data);
        })
        .catch(() => {
          // Silent: version and announcement are an extra, not a requirement.
        });
    void load();
    // Without this the admin who just switched the announcement on didn't see it
    // until a page reload.
    window.addEventListener(PUBLIC_INFO_STALE, load);
    return () => {
      current = false;
      window.removeEventListener(PUBLIC_INFO_STALE, load);
    };
  }, []);

  return info;
}

/** Version with its exact origin appended — for the hover tooltip. */
export function describeVersion(info: PublicInfo | null): string {
  if (!info) return '';
  const parts = [`commit ${info.commit}`];
  if (info.builtAt) parts.push(new Date(info.builtAt).toLocaleString());
  return parts.join(' · ');
}
