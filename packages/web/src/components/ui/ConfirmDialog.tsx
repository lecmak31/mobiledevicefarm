import { useEffect, useRef, useId } from 'react';
import type { ReactNode } from 'react';

/**
 * Shared confirmation dialog instead of the native `window.confirm`, which popped
 * up as an ugly browser alert, broke context, and showed raw data (e.g. a package
 * name). It follows the theme and is accessible: `dialog` role, `aria-modal`,
 * backdrop click and Escape cancel, and on open focus lands on the confirm button
 * (Enter confirms). It grew out of the "Release" dialog when the same pattern was
 * needed for uninstall — one component instead of a copy in every tab.
 */
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  confirmLabel: string;
  /** Cancel label; omitted = a single button (the dialog acts like an alert). */
  cancelLabel?: string;
  /** Red confirm button for irreversible actions. */
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Content below the title — text or richer JSX (e.g. a name + warning). */
  children?: ReactNode;
  /**
   * Dialog width (a Tailwind class). Narrow `max-w-sm` by default — fits a short
   * confirmation. Dialogs with a form (e.g. release with a rating and comment) pass
   * a wider class to give room to type.
   */
  maxWidthClass?: string;
}

export default function ConfirmDialog({
  open,
  title,
  confirmLabel,
  cancelLabel,
  destructive = false,
  onConfirm,
  onCancel,
  children,
  maxWidthClass = 'max-w-sm',
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (open) confirmRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const confirmButton = destructive
    ? 'bg-brand-red hover:bg-brand-red-dark text-white focus-visible:ring-brand-red'
    : 'bg-brand-navy hover:bg-brand-navy text-white focus-visible:ring-brand-navy';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onCancel}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
    >
      <div
        className={`bg-surface rounded-xl shadow-xl border border-border-subtle w-full ${maxWidthClass} p-5`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-base font-semibold text-content">{title}</h2>
        {children != null && (
          <div className="text-sm text-content-muted mt-2 leading-snug">{children}</div>
        )}
        <div className="flex justify-end gap-2 mt-5">
          {cancelLabel != null && (
            <button
              onClick={onCancel}
              className="px-3 py-1.5 rounded-lg text-sm font-medium border border-border-strong text-content hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
            >
              {cancelLabel}
            </button>
          )}
          <button
            ref={confirmRef}
            onClick={onConfirm}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${confirmButton}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
