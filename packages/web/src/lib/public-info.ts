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
export function usePublicInfo(): PublicInfo | null {
  const [info, setInfo] = useState<PublicInfo | null>(null);

  useEffect(() => {
    let current = true;
    publicApi
      .info()
      .then((data) => {
        if (current) setInfo(data);
      })
      .catch(() => {
        // Silent: version and announcement are an extra, not a requirement.
      });
    return () => {
      current = false;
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
