import { HIDEABLE_NAV_PATHS } from '@mdf/shared';
import type { TranslationKey } from '../../lib/i18n/index.js';

export interface NavItem {
  path: string;
  labelKey: TranslationKey;
  permission: string | null;
}

/**
 * Nav bar.
 *
 * The order follows the workflow: devices, then what happens around them, and
 * finally your own account and farm settings.
 */
export const NAV_ITEMS: NavItem[] = [
  { path: '/', labelKey: 'nav.devices', permission: null },
  { path: '/dashboard', labelKey: 'nav.dashboard', permission: null },
  { path: '/bookings', labelKey: 'nav.bookings', permission: null },
  { path: '/admin/users', labelKey: 'nav.users', permission: 'admin' },
  { path: '/admin/teams', labelKey: 'nav.teams', permission: 'admin' },
  { path: '/admin/pools', labelKey: 'nav.pools', permission: 'admin' },
  { path: '/settings/adb-keys', labelKey: 'nav.adbKeys', permission: null },
  { path: '/artifacts', labelKey: 'nav.artifacts', permission: null },
  { path: '/settings/tokens', labelKey: 'nav.tokens', permission: null },
  { path: '/audit', labelKey: 'nav.audit', permission: 'admin' },
  { path: '/feedback', labelKey: 'nav.feedback', permission: 'admin' },
  { path: '/settings/farm', labelKey: 'nav.settings', permission: null },
];

/**
 * Tabs visible to a given person.
 *
 * Two independent filters: permissions decide what someone may not do, and admin
 * hiding decides what the farm simply doesn't use. The first is access control,
 * the second screen tidiness — which is why hiding a tab does not close its API.
 */
export function visibleNavItems(
  items: NavItem[],
  options: { isAdmin: boolean; hidden: readonly string[] }
): NavItem[] {
  return items.filter((item) => {
    if (item.permission === 'admin' && !options.isAdmin) return false;
    return !options.hidden.includes(item.path);
  });
}

/**
 * Whether a path belongs to an admin-only tab. Same source as the nav bar, so a
 * tab hidden from someone can't still be reached by typing its URL.
 */
export function isAdminOnlyPath(pathname: string, items: NavItem[] = NAV_ITEMS): boolean {
  return items.some(
    (item) => item.permission === 'admin' && (pathname === item.path || pathname.startsWith(`${item.path}/`))
  );
}

/** Whether a path is hidden — navigating to it directly should return to the home page. */
export function isHiddenPath(pathname: string, hidden: readonly string[]): boolean {
  return hidden.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`)
  );
}

/** Tabs an admin can hide, in the order from the bar. */
export const HIDEABLE_ITEMS = NAV_ITEMS.filter((item) =>
  (HIDEABLE_NAV_PATHS as readonly string[]).includes(item.path)
);
