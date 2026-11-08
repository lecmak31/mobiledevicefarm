import { useCallback, useEffect, useRef, useState } from 'react';
import { iosApi } from '../../lib/api.js';
import { useT } from '../../lib/i18n/index.js';
import { useIosAudio } from './useIosAudio.js';
import AccessibilityAudit from './AccessibilityAudit.js';

export default function IosAccessibility({ serial, canControl }: { serial: string; canControl: boolean }) {
  const t = useT();
  const [audioOn, setAudioOn] = useState(false);
  // VoiceOver with no sound is pointless in the preview: turning it on also turns
  // the phone's audio on, and turning it off takes the audio along — but only when
  // VoiceOver was the one that switched it on.
  const audioByVoiceOver = useRef(false);
  const audioStatus = useIosAudio(serial, audioOn && canControl);
  // Losing the session (phone takeover) must not leave a dangling stream.
  useEffect(() => { if (!canControl) setAudioOn(false); }, [canControl]);
  const audioHint =
    audioStatus === 'connecting' ? t('ios.audioConnecting')
    : audioStatus === 'playing' ? t('ios.audioPlaying')
    : audioStatus === 'unavailable' ? t('ios.audioUnavailable')
    : audioStatus === 'error' ? t('ios.audioError')
    : null;
  const [state, setState] = useState<{ voiceOver: boolean } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await iosApi.accessibility(serial, controller.signal);
      if (!controller.signal.aborted) setState(result);
    }
    catch {
      if (!controller.signal.aborted) { setState(null); setError(t('ios.a11yReadFailed')); }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }, [serial, t]);

  useEffect(() => {
    setState(null);
    void load();
    return () => { pending.current?.abort(); };
  }, [load]);

  async function change() {
    if (!canControl || busy || !state) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await iosApi.setAccessibility(serial, !state.voiceOver, controller.signal);
      if (!controller.signal.aborted) {
        setState(result);
        if (result.voiceOver && !audioOn) { audioByVoiceOver.current = true; setAudioOn(true); }
        if (!result.voiceOver && audioByVoiceOver.current) { audioByVoiceOver.current = false; setAudioOn(false); }
      }
    }
    catch {
      // The command may have landed despite the error response. Until a re-read
      // we don't show the previous state as confirmed.
      if (!controller.signal.aborted) { setState(null); setError(t('ios.a11yChangeFailed')); }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }

  return <div className="space-y-4">
    <button type="button" onClick={() => void load()} disabled={busy}
      className="px-3 py-1.5 text-sm rounded-lg bg-surface-raised text-content disabled:opacity-50">
      ⟳ {t('ios.infoRefresh')}
    </button>
    {busy && <p role="status" className="text-sm text-content-muted">{t('common.loading')}</p>}
    {error && <p role="alert" className="text-sm text-danger-content">{error}</p>}
    <div className="bg-surface-raised rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-content">{t('ios.voiceOver')}</p>
          <p className="text-xs text-content-faint">{t('ios.voiceOverDescription')}</p>
        </div>
        {state && <button type="button" role="switch" aria-checked={state.voiceOver}
          aria-label={t('ios.voiceOver')} onClick={() => void change()} disabled={busy || !canControl}
          className={`relative shrink-0 w-10 h-5 rounded-full transition-colors ${state.voiceOver ? 'bg-brand-navy' : 'bg-border-strong'} disabled:opacity-50`}>
          <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${state.voiceOver ? 'left-5' : 'left-0.5'}`} />
        </button>}
      </div>
      <p className="text-xs text-content-muted">{t('ios.voiceOverAudio')}</p>
    </div>
    <div className="bg-surface-raised rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-content">{t('ios.audio')}</p>
          <p className="text-xs text-content-faint">{t('ios.audioDescription')}</p>
        </div>
        <button type="button" role="switch" aria-checked={audioOn}
          aria-label={t('ios.audio')} onClick={() => { audioByVoiceOver.current = false; setAudioOn((v) => !v); }} disabled={!canControl}
          className={`relative shrink-0 w-10 h-5 rounded-full transition-colors ${audioOn ? 'bg-brand-navy' : 'bg-border-strong'} disabled:opacity-50`}>
          <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${audioOn ? 'left-5' : 'left-0.5'}`} />
        </button>
      </div>
      {audioHint && <p role="status"
        className={`text-xs ${audioStatus === 'error' || audioStatus === 'unavailable' ? 'text-danger-content' : 'text-content-muted'}`}>
        {audioHint}
      </p>}
    </div>
    <div className="bg-surface-raised rounded-lg p-4">
      {/* Accessibility audit: shared WCAG engine, WDA tree + screenshot. No 200% variant (iOS). */}
      <AccessibilityAudit serial={serial} audit={iosApi.a11yAudit} showScale={false} />
    </div>
  </div>;
}
