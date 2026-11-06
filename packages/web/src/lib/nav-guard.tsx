import { createContext, useCallback, useContext, useRef, type ReactNode } from 'react';

/**
 * Guard for in-app navigation.
 *
 * The phone control screen holds a session that must be released on exit, so when
 * the operator clicks a tab (not Back/Release) the page needs to intervene before
 * the transition; it registers a function the nav bar calls before every move.
 * React Router's `useBlocker` can't be used — the app runs on a component
 * `<BrowserRouter>` and `useBlocker` requires a data router (`createBrowserRouter`)
 * or it throws, so we intercept `onClick` on the bar's links instead. `run(to)`
 * returns `true` when the page took over (showed its own modal) and the link
 * should hold back; `false` means let it through.
 */
type GuardFn = (to: string) => boolean;

interface NavGuardApi {
  register: (fn: GuardFn | null) => void;
  run: (to: string) => boolean;
}

const NavGuardContext = createContext<NavGuardApi | null>(null);

export function NavGuardProvider({ children }: { children: ReactNode }) {
  const guardRef = useRef<GuardFn | null>(null);

  const register = useCallback((fn: GuardFn | null) => {
    guardRef.current = fn;
  }, []);

  const run = useCallback((to: string) => {
    const fn = guardRef.current;
    return fn ? fn(to) : false;
  }, []);

  return (
    <NavGuardContext.Provider value={{ register, run }}>
      {children}
    </NavGuardContext.Provider>
  );
}

/**
 * Without a provider the guard is passive: `run` never intercepts and `register`
 * does nothing. This keeps the nav bar working where there's no context (e.g.
 * tests rendering `Layout` alone).
 */
const IDLE: NavGuardApi = { register: () => {}, run: () => false };

export function useNavGuard(): NavGuardApi {
  return useContext(NavGuardContext) ?? IDLE;
}
