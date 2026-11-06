import type { ButtonHTMLAttributes } from 'react';

/**
 * An action in a table row.
 *
 * These used to be colored text — in a row full of other colored labels ("free",
 * "taken by…") it read like another status, not something to click. A border and a
 * hover background make it clear it's a button.
 *
 * The `danger` variant marks irreversible actions: deleting a key, revoking a
 * token, cancelling a booking.
 */
interface RowActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: 'default' | 'danger';
}

export default function RowAction({
  tone = 'default',
  className = '',
  ...props
}: RowActionProps) {
  const colors =
    tone === 'danger'
      ? 'border-danger-border text-danger-content hover:bg-danger-surface'
      : 'border-border-strong text-content hover:bg-surface-raised';

  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 disabled:hover:bg-transparent ${colors} ${className}`}
      {...props}
    />
  );
}
