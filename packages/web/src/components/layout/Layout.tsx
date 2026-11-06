import { Link, useLocation } from 'react-router';
import Announcement from './Announcement.js';
import { usePublicInfo, describeVersion } from '../../lib/public-info.js';
import { useAuth } from '../../lib/auth-context.js';
import { useT } from '../../lib/i18n/index.js';
import { useHiddenNav } from '../../lib/settings-context.js';
import { useNavGuard } from '../../lib/nav-guard.js';
import { NAV_ITEMS, visibleNavItems } from './nav-items.js';
import Preferences from './Preferences.js';
import type { ReactNode } from 'react';


export default function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const t = useT();

  const isAdmin =
    user?.role === 'super-admin' || user?.role === 'admin';
  const items = visibleNavItems(NAV_ITEMS, { isAdmin, hidden: useHiddenNav() });
  const info = usePublicInfo();
  // Nav guard: the phone control page can take over a transition (show a
  // session-release modal) instead of letting a tab quietly end the session.
  const { run: navGuard } = useNavGuard();
  const transition = (to: string) => (e: { preventDefault: () => void }) => {
    if (navGuard(to)) e.preventDefault();
  };


  return (
    <div className="min-h-screen bg-canvas font-sans">
      <header className="bg-brand-surface text-brand-content shadow-lg">
        {/*
          The bar grew with the app and stopped fitting at ten items: the logo
          touched the first tab and longer names wrapped onto two lines. Hence the
          gap from the logo, no-wrap names, and horizontal scrolling instead of
          wrapping — the nav bar must stay one line.
        */}
        <div className="max-w-screen-2xl mx-auto px-4 h-14 flex items-center justify-between gap-6">
          <Link to="/" onClick={transition('/')} className="flex items-center gap-2 flex-shrink-0">
            <span className="text-xl font-bold tracking-tight">
              <span className="text-brand-red">Mobile</span>DeviceFarm
            </span>
            {/*
              Version next to the name, not in Settings: a "doesn't work" report
              without a version starts with a question the reporter usually can't
              answer. Commit short hash and build time in the tooltip.
            */}
            {info && (
              <span
                title={describeVersion(info)}
                className="text-xs text-brand-content/50 whitespace-nowrap"
              >
                v{info.version}
              </span>
            )}
          </Link>

          <nav className="flex items-center gap-5 overflow-x-auto min-w-0">
            {items.map((item) => {
              const active = location.pathname === item.path || (item.path !== '/' && location.pathname.startsWith(item.path));
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={transition(item.path)}
                  className={`text-sm font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'text-brand-content border-b-2 border-brand-red pb-0.5'
                      : 'text-brand-content/70 hover:text-brand-content'
                  }`}
                >
                  {t(item.labelKey)}
                </Link>
              );
            })}

          </nav>

          {/* Outside the tab bar: the bar scrolls, but these items must stay
              visible always — otherwise "Log out" falls off the edge. */}
          <div className="pl-4 border-l border-brand-content/20 flex items-center gap-3 flex-shrink-0">
              <Preferences />
              <span className="text-sm text-brand-content/70 whitespace-nowrap">
                {user?.name}
                <span className="ml-1.5 text-xs bg-brand-content/10 px-1.5 py-0.5 rounded whitespace-nowrap">
                  {user?.role}
                </span>
              </span>
              <button
                onClick={logout}
                className="text-sm text-brand-content/60 hover:text-brand-content transition-colors whitespace-nowrap"
              >
                {t('nav.logout')}
              </button>
            </div>

        </div>
      </header>

      <Announcement info={info} />

      <main className="max-w-screen-2xl mx-auto px-4 py-6">{children}</main>
    </div>
  );
}
