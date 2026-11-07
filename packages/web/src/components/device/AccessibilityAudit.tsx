import { useRef, useState } from 'react';
import { deviceApi } from '../../lib/api.js';
import { useI18n, type TranslationKey } from '../../lib/i18n/index.js';

type Result = Awaited<ReturnType<typeof deviceApi.a11yAudit>>;
type ScaleResult = Awaited<ReturnType<typeof deviceApi.a11yAuditScale>>;
type Finding = Result['violations'][number];

// The engine's rule ids (wire values) → the sentence in the UI language.
const RULE_TEXT: Record<string, TranslationKey> = {
  'brak-etykiety': 'a11y.rule.noLabel',
  'pole-bez-etykiety': 'a11y.rule.fieldNoLabel',
  'pole-z-opisem': 'a11y.rule.fieldWithDescription',
  'maly-cel': 'a11y.rule.smallTarget',
  'duplikat-etykiety': 'a11y.rule.duplicateLabel',
  'klikalny-w-klikalnym': 'a11y.rule.nestedClickable',
  'etykieta-smieciowa': 'a11y.rule.redundantLabel',
  'uciety-tekst': 'a11y.rule.truncatedText',
  'klikalny-bez-fokusa': 'a11y.rule.noFocus',
  'slaby-kontrast': 'a11y.rule.lowContrast',
  'slaby-kontrast-ikony': 'a11y.rule.lowIconContrast',
};

/**
 * The view folds both runs into one shape.
 *
 * A plain audit and the 200% comparison differ in what they list — everything vs.
 * just the delta — but draw identically, on a screenshot from the same moment. One
 * structure instead of two branches in the view.
 */
interface View {
  violations: Finding[];
  elementsChecked: number;
  withContrast: boolean;
  /** Package of the app whose window the audit targeted (or null). */
  pkg: string | null;
  screenshot: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  /** Set only for the enlarged-font comparison. */
  scale?: { before: number; after: number; was: number };
}

/**
 * Automatic screen audit — results on the screenshot, not just in a list.
 *
 * A bare list of violations forces people to copy coordinates and hunt for the
 * element by eye; with nine entries on a complex screen that's minutes wasted. A
 * box drawn on the screenshot answers the only question a tester has after reading
 * the violations: "where is it".
 *
 * The screenshot comes in the same response as the results — fetched separately it
 * would show a different screen and the outlines would land off-target.
 */

const COLORS: Record<Finding['severity'], string> = {
  error: '#C24A3C',
  warning: '#E8833A',
  suspected: '#8A8A8A',
};

/**
 * The component is almost entirely platform-independent — it draws from a
 * normalized `Finding[]` + screenshot. Android injects `deviceApi` (the default)
 * with the 200% font variant; iOS injects `iosApi.a11yAudit` and hides the scale
 * button (iOS Dynamic Type can't be set via WDA/go-ios).
 */
export default function AccessibilityAudit({
  serial,
  audit = deviceApi.a11yAudit,
  auditScale = deviceApi.a11yAuditScale,
  showScale = true,
}: {
  serial: string;
  audit?: (serial: string) => Promise<Result>;
  auditScale?: (serial: string) => Promise<ScaleResult>;
  showScale?: boolean;
}) {
  const { t, language } = useI18n();
  const [result, setResult] = useState<View | null>(null);
  const [inProgress, setInProgress] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [errorState, setErrorState] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  async function fromRun(action2: () => Promise<View>) {
    setInProgress(true);
    setErrorState(false);
    setSelected(null);
    try {
      setResult(await action2());
    } catch {
      setErrorState(true);
    } finally {
      setInProgress(false);
    }
  }

  const check = () => fromRun(() => audit(serial));

  const checkScale = () =>
    fromRun(async () => {
      const w: ScaleResult = await auditScale(serial);
      return {
        // We show the delta, not everything: what was already there at normal
        // size the tester saw in the first run.
        violations: w.new,
        elementsChecked: w.after.elementsChecked,
        withContrast: w.after.withContrast,
        pkg: w.pkg,
        screenshot: w.screenshot,
        imageWidth: w.imageWidth,
        imageHeight: w.imageHeight,
        scale: { before: w.scaleBefore, after: w.scaleAfter, was: w.before.violations.length },
      };
    });

  function point2(i: number) {
    setSelected(i === selected ? null : i);
    listRef.current?.querySelector(`[data-naruszenie="${i}"]`)?.scrollIntoView({
      block: 'nearest',
    });
  }

  // A provider older than `params` only sends the Polish sentence — show that then.
  const describe = (n: Finding) => {
    const key = RULE_TEXT[n.rule];
    if (!key || !n.params) return n.description;
    const vars: Record<string, string> = Object.fromEntries(
      Object.entries(n.params).map(([k, v]) => [
        k,
        typeof v === 'number' ? v.toLocaleString(language, { maximumFractionDigits: 1 }) : v,
      ])
    );
    return t(key, vars);
  };

  const severityLabel = (w: Finding['severity']) =>
    t(w === 'error' ? 'a11y.severityError' : w === 'warning' ? 'a11y.severityWarning' : 'a11y.severitySuspected');

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium text-content">{t('a11y.audit')}</p>
        <p className="text-xs text-content-faint mt-0.5 mb-1">{t('a11y.auditHint')}</p>
        <details className="mb-2 text-xs">
          <summary className="cursor-pointer select-none text-info-content hover:underline">
            {t('a11y.whatChecked')}
          </summary>
          <div className="mt-2 space-y-2 text-content-muted">
            <div>
              <p className="font-medium text-content">{t('a11y.checkGroupLabels')}</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>{t('a11y.checkMissingLabel')}</li>
                <li>{t('a11y.checkFieldNoLabel')}</li>
                <li>{t('a11y.checkFieldContentDesc')}</li>
                <li>{t('a11y.checkJunkLabel')}</li>
                <li>{t('a11y.checkDuplicateLabel')}</li>
                <li>{t('a11y.checkNestedClickable')}</li>
              </ul>
            </div>
            <div>
              <p className="font-medium text-content">{t('a11y.checkGroupContrast')}</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>{t('a11y.checkTextContrast')}</li>
                <li>{t('a11y.checkIconContrast')}</li>
              </ul>
            </div>
            <div>
              <p className="font-medium text-content">{t('a11y.checkGroupTouch')}</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>{t('a11y.checkTouchTarget')}</li>
                <li>{t('a11y.checkNotFocusable')}</li>
              </ul>
            </div>
            <div>
              <p className="font-medium text-content">{t('a11y.checkGroupText')}</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>{t('a11y.checkTruncated')}</li>
                <li>{t('a11y.checkFontScale')}</li>
              </ul>
            </div>
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={check}
            disabled={inProgress}
            className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50"
          >
            {inProgress ? t('a11y.auditRunning') : t('a11y.auditRun')}
          </button>
          {showScale && (
            <button
              onClick={checkScale}
              disabled={inProgress}
              title={t('a11y.auditScaleHint')}
              className="border border-border-strong text-content px-3 py-1.5 rounded-lg text-sm font-medium hover:bg-surface-raised disabled:opacity-50"
            >
              {t('a11y.auditScale')}
            </button>
          )}
        </div>
      </div>

      {errorState && <p className="text-sm text-danger-content">{t('a11y.auditFailed')}</p>}

      {result && (
        <>
          <p className="text-xs text-content-muted">
            {result.scale
              ? t('a11y.auditScaleSummary', {
                  count: String(result.violations.length),
                  scale: String(result.scale.after),
                  was: String(result.scale.was),
                })
              : t('a11y.auditSummary', {
                  count: String(result.violations.length),
                  elements: String(result.elementsChecked),
                })}
            {!result.withContrast && ` — ${t('a11y.auditNoContrast')}`}
          </p>

          {result.pkg && (
            <p className="text-[11px] text-content-faint">
              {t('a11y.auditChecked', { pkg: result.pkg })}
            </p>
          )}

          {result.violations.length === 0 ? (
            result.elementsChecked === 0 ? (
              // Zero elements isn't "clean" but "couldn't be read" — a protected
              // screen (FLAG_SECURE) or an app that doesn't expose its tree.
              <p className="text-sm text-warn-content">{t('a11y.auditUnreadable')}</p>
            ) : (
              <p className="text-sm text-ok-content">
                {result.scale ? t('a11y.auditScaleClean') : t('a11y.auditClean')}
              </p>
            )
          ) : (
            <div className="flex gap-3 items-start">
              {result.screenshot && result.imageWidth && result.imageHeight && (
                /*
                  We draw the outlines in an SVG over the image, in its own
                  coordinate system (`viewBox`). That way scaling the image to the
                  panel width needs no manual recalculation — and the panel varies,
                  since it shares space with the phone preview.
                */
                <div className="relative flex-shrink-0" style={{ width: 220 }}>
                  <img
                    src={`data:image/png;base64,${result.screenshot}`}
                    alt={t('a11y.auditShot')}
                    className="w-full rounded-lg border border-border-subtle"
                  />
                  <svg
                    viewBox={`0 0 ${result.imageWidth} ${result.imageHeight}`}
                    className="absolute inset-0 w-full h-full"
                    preserveAspectRatio="none"
                  >
                    {result.violations.map((n, i) => (
                      <rect
                        key={i}
                        x={n.rect.x1}
                        y={n.rect.y1}
                        width={Math.max(1, n.rect.x2 - n.rect.x1)}
                        height={Math.max(1, n.rect.y2 - n.rect.y1)}
                        fill={selected === i ? COLORS[n.severity] : 'none'}
                        fillOpacity={selected === i ? 0.25 : 0}
                        stroke={COLORS[n.severity]}
                        strokeWidth={selected === i ? 10 : 4}
                        role="button"
                        aria-label={`${severityLabel(n.severity)}: ${n.element}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => point2(i)}
                      />
                    ))}
                  </svg>
                </div>
              )}

              <ul ref={listRef} className="space-y-1.5 flex-1 min-w-0 max-h-[70vh] overflow-auto">
                {result.violations.map((n, i) => (
                  <li key={i} data-naruszenie={i}>
                    <button
                      onClick={() => point2(i)}
                      className={`w-full text-left border rounded-lg p-2 transition-colors ${
                        selected === i
                          ? 'border-border-strong bg-surface-raised'
                          : 'border-border-subtle hover:bg-surface-raised'
                      }`}
                    >
                      <span className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                            n.severity === 'error'
                              ? 'bg-danger-surface text-danger-content'
                              : n.severity === 'warning'
                                ? 'bg-warn-surface text-warn-content'
                                : 'bg-surface-raised text-content-muted'
                          }`}
                        >
                          {severityLabel(n.severity)}
                        </span>
                        <span className="text-xs font-medium text-content">{n.element}</span>
                        <span className="text-[10px] text-content-faint">{n.criterion}</span>
                      </span>
                      <span className="block text-xs text-content-muted mt-1 leading-snug">{describe(n)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
