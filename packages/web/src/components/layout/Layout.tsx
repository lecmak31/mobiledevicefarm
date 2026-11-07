import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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


  const isActive = (path: string) =>
    location.pathname === path || (path !== '/' && location.pathname.startsWith(path));

  // How many tabs fit on one line; the rest go under "More". Measured from a hidden
  // copy of the labels, so it follows the language, the font and the window width.
  const wrapRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(items.length);
  const [moreOpen, setMoreOpen] = useState(false);
  const labelsKey = items.map((i) => t(i.labelKey)).join('|');

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const measure = measureRef.current;
    // No ResizeObserver (jsdom in unit tests): keep every tab inline.
    if (!wrap || !measure || typeof ResizeObserver === 'undefined') return;
    const GAP = 20; // gap-5
    const recompute = () => {
      const widths = Array.from(measure.children).map((el) => (el as HTMLElement).offsetWidth);
      const moreWidth = widths.pop() ?? 0;
      const available = wrap.clientWidth;
      const all = widths.reduce((sum, w) => sum + w, 0) + GAP * Math.max(0, widths.length - 1);
      if (all <= available) return setFit(widths.length);
      let used = 0;
      let count = 0;
      for (const w of widths) {
        const next = used + (count ? GAP : 0) + w;
        if (next + GAP + moreWidth > available) break;
        used = next;
        count++;
      }
      setFit(count);
    };
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(wrap);
    // Webfonts change label widths once they load.
    document.fonts?.ready.then(recompute).catch(() => {});
    return () => observer.disconnect();
  }, [labelsKey]);

  useEffect(() => setMoreOpen(false), [location.pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const inline = items.slice(0, fit);
  const overflow = items.slice(fit);

  return (
    <div className="min-h-screen bg-canvas font-sans">
      <header className="bg-brand-surface text-brand-content shadow-lg">
        {/*
          The bar grew with the app and stopped fitting at ten items: the logo
          touched the first tab and longer names wrapped onto two lines. Hence the
          gap from the logo, no-wrap names, and tabs that don't fit moving under
          "More" — the nav bar must stay one line.
        */}
        <div className="max-w-screen-2xl mx-auto px-4 h-14 flex items-center justify-between gap-6">
          <Link to="/" onClick={transition('/')} className="flex items-center gap-2 flex-shrink-0">
            {/*
              Wordmark: the "MDF" ligature with the middle letter in the petrol
              accent. aria-label keeps the full product name for screen readers,
              since the visible mark is only the initials.
            */}
            <span
              className="font-display text-2xl font-extrabold tracking-tight leading-none"
              aria-label="MobileDeviceFarm"
            >
              M<span className="text-accent-content">D</span>F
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

          {/*
            Priority+ nav (fit what fits, the rest under "More"): a hidden scroll
            area cut items off with no hint that more existed past the edge.
          */}
          <div ref={wrapRef} className="relative flex-1 min-w-0 flex items-center gap-5">
            <div ref={measureRef} aria-hidden="true" className="absolute invisible pointer-events-none h-0 overflow-hidden flex gap-5">
              {items.map((item) => (
                <span key={item.path} className="text-sm font-medium whitespace-nowrap">{t(item.labelKey)}</span>
              ))}
              <span className="text-sm font-medium whitespace-nowrap">{t('nav.more')} ▾</span>
            </div>

            <nav aria-label={t('nav.main')} className="flex items-center gap-5 min-w-0">
              {inline.map((item) => (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={transition(item.path)}
                  aria-current={isActive(item.path) ? 'page' : undefined}
                  className={`text-sm font-medium whitespace-nowrap transition-colors ${
                    isActive(item.path)
                      ? 'text-brand-content border-b-2 border-accent-content pb-0.5'
                      : 'text-brand-content/70 hover:text-brand-content'
                  }`}
                >
                  {t(item.labelKey)}
                </Link>
              ))}
            </nav>

            {overflow.length > 0 && (
              <div ref={moreRef} className="relative flex-shrink-0">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((o) => !o)}
                  className={`text-sm font-medium whitespace-nowrap transition-colors ${
                    overflow.some((i) => isActive(i.path))
                      ? 'text-brand-content border-b-2 border-accent-content pb-0.5'
                      : 'text-brand-content/70 hover:text-brand-content'
                  }`}
                >
                  {t('nav.more')} ▾
                </button>
                {moreOpen && (
                  <div role="menu" className="absolute left-0 top-full mt-2 z-50 min-w-48 rounded-lg border border-border-subtle bg-surface py-1 shadow-lg">
                    {overflow.map((item) => (
                      <Link
                        key={item.path}
                        to={item.path}
                        role="menuitem"
                        onClick={transition(item.path)}
                        aria-current={isActive(item.path) ? 'page' : undefined}
                        className={`block px-3 py-1.5 text-sm whitespace-nowrap hover:bg-surface-raised ${
                          isActive(item.path) ? 'font-medium text-accent-content' : 'text-content'
                        }`}
                      >
                        {t(item.labelKey)}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Outside the tab bar: tabs may move under "More", but these must
              stay visible always — otherwise "Log out" falls off the edge. */}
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
