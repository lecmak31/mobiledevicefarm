import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { iosApi } from '../../lib/api.js';

type Action = 'next' | 'prev' | 'first' | 'last' | 'activate';

/** Keys of the accessibility navigation mode (VoiceOver-like order, Inspector service). */
export const AX_KEYS: Record<string, Action> = {
  ArrowRight: 'next', ArrowDown: 'next',
  ArrowLeft: 'prev', ArrowUp: 'prev',
  Home: 'first', End: 'last',
  Enter: 'activate', ' ': 'activate',
};

/**
 * Keyboard navigation over the iPhone's accessibility elements: arrows move, Enter
 * activates, Escape leaves. The element's description is shown (aria-live) and read
 * aloud by the browser — the phone's VoiceOver doesn't follow this focus
 * (notes/en/ios-preview-cmio.md), so the browser does the speaking.
 */
export function useAxNav(serial: string | undefined, enabled: boolean) {
  const [active, setActive] = useState(false);
  const [description, setDescription] = useState('');
  const [error, setError] = useState(false);
  const [speak, setSpeak] = useState(true);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const activeRef = useRef(false);
  activeRef.current = active;

  const say = useCallback((text: string) => {
    if (!speak || !text || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || 'pl-PL';
    window.speechSynthesis.speak(u);
  }, [speak]);

  const run = useCallback((action: Action) => {
    if (!serial) return;
    const task = async () => {
      try {
        const r = await iosApi.axNav(serial, action);
        setError(false);
        if (action !== 'activate') {
          setDescription(r.description ?? '');
          say(r.description ?? '');
        }
      } catch {
        setError(true);
      }
    };
    queue.current = queue.current.then(task, task);
  }, [serial, say]);

  const stop = useCallback(() => {
    setActive(false);
    setDescription('');
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    if (serial) void iosApi.axNav(serial, 'off').catch(() => {});
  }, [serial]);

  const toggle = useCallback(() => {
    if (active) { stop(); return; }
    setActive(true);
    setError(false);
    run('next');
  }, [active, stop, run]);

  // Losing the session (or the page) ends the mode on the phone too.
  useEffect(() => { if (!enabled && active) stop(); }, [enabled, active, stop]);
  // Leaving the screen with the mode on turns it off on the phone (only then).
  useEffect(() => () => {
    if (serial && activeRef.current) void iosApi.axNav(serial, 'off').catch(() => {});
  }, [serial]);

  /** True when the key belonged to the mode (the caller then doesn't send it to the phone). */
  const handleKey = useCallback((e: ReactKeyboardEvent<HTMLElement>): boolean => {
    if (!active || e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === 'Escape') { e.preventDefault(); stop(); return true; }
    const action = AX_KEYS[e.key];
    if (!action) return false;
    e.preventDefault();
    run(action);
    return true;
  }, [active, run, stop]);

  return { active, toggle, description, error, speak, setSpeak, handleKey };
}
