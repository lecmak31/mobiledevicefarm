import { describe, it, expect } from 'vitest';
import { HIDEABLE_NAV_PATHS } from '@mdf/shared';
import {
  NAV_ITEMS,
  HIDEABLE_ITEMS,
  visibleNavItems,
  isHiddenPath,
  isAdminOnlyPath,
} from '../src/components/layout/nav-items.js';

/**
 * Tab visibility.
 *
 * Two filters at once — permissions and admin hiding — are easy to confuse, so
 * each gets its own case here, and one checks their combination.
 */
describe('Zakładki paska nawigacji', () => {
  const all = { isAdmin: true, hidden: [] as string[] };

  it('administrator widzi komplet', () => {
    expect(visibleNavItems(NAV_ITEMS, all)).toHaveLength(NAV_ITEMS.length);
  });

  it('zwykły użytkownik nie widzi zakładek administratora', () => {
    const visible = visibleNavItems(NAV_ITEMS, { isAdmin: false, hidden: [] });
    expect(visible.some((i) => i.permission === 'admin')).toBe(false);
    expect(visible.some((i) => i.path === '/artifacts')).toBe(true);
  });

  it('ukrywa wskazane zakładki', () => {
    const visible = visibleNavItems(NAV_ITEMS, {
      isAdmin: true,
      hidden: ['/artifacts', '/bookings'],
    });
    expect(visible.map((i) => i.path)).not.toContain('/artifacts');
    expect(visible.map((i) => i.path)).not.toContain('/bookings');
  });

  it('ukrycie działa też na administratora', () => {
    // The setting is global: if an admin saw hidden tabs, they wouldn't see the
    // effect of their own change.
    const visible = visibleNavItems(NAV_ITEMS, {
      isAdmin: true,
      hidden: ['/admin/teams'],
    });
    expect(visible.map((i) => i.path)).not.toContain('/admin/teams');
  });

  it('urządzeń i ustawień farmy nie da się ukryć', () => {
    // The first is the home page; the second would remove access to the toggle
    // that just hid them.
    const visible = visibleNavItems(NAV_ITEMS, {
      isAdmin: true,
      hidden: [...HIDEABLE_NAV_PATHS],
    });
    expect(visible.map((i) => i.path)).toEqual(['/', '/settings/farm']);
  });

  it('każda ukrywalna ścieżka istnieje w pasku', () => {
    // A path in the hideable list but missing from the bar would give a checkbox
    // with no effect.
    const paths = NAV_ITEMS.map((i) => i.path);
    for (const path of HIDEABLE_NAV_PATHS) {
      expect(paths, path).toContain(path);
    }
    expect(HIDEABLE_ITEMS).toHaveLength(HIDEABLE_NAV_PATHS.length);
  });

  it('rozpoznaje ścieżkę ukrytą wraz z podstronami', () => {
    // Navigating directly to /artifacts/anything should also return to the home page.
    expect(isHiddenPath('/artifacts', ['/artifacts'])).toBe(true);
    expect(isHiddenPath('/artifacts/123', ['/artifacts'])).toBe(true);
    expect(isHiddenPath('/', ['/artifacts'])).toBe(false);
  });

  it('nie myli ścieżek o wspólnym początku', () => {
    // Hiding '/settings/tokens' must not hide '/settings/farm'.
    expect(isHiddenPath('/settings/farm', ['/settings/tokens'])).toBe(false);
  });

  // The route guard reads the same list as the bar: an admin-only tab can't be
  // reached by URL either.
  it('rozpoznaje ścieżki tylko dla administratora (z podstronami)', () => {
    for (const path of ['/admin/users', '/admin/teams', '/admin/pools', '/audit', '/feedback']) {
      expect(isAdminOnlyPath(path)).toBe(true);
    }
    expect(isAdminOnlyPath('/admin/users/123')).toBe(true);
    for (const path of ['/', '/bookings', '/artifacts', '/settings/farm', '/settings/tokens', '/auditorium']) {
      expect(isAdminOnlyPath(path)).toBe(false);
    }
  });
});
