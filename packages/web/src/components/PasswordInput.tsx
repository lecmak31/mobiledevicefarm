import { useState, type ComponentProps } from 'react';
import { useT } from '../lib/i18n/index.js';

/** Caps Lock is a common reason login is refused despite the right password. */
export default function PasswordInput({
  id,
  onKeyDown,
  onKeyUp,
  onBlur,
  'aria-describedby': description,
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { id: string }) {
  const t = useT();
  const [capsLock, setCapsLock] = useState(false);
  const capsId = `${id}-caps-lock`;

  return (
    <>
      <input
        {...props}
        id={id}
        type="password"
        aria-describedby={[description, capsLock ? capsId : undefined].filter(Boolean).join(' ') || undefined}
        onKeyDown={(event) => {
          setCapsLock(event.getModifierState('CapsLock'));
          onKeyDown?.(event);
        }}
        onKeyUp={(event) => {
          setCapsLock(event.getModifierState('CapsLock'));
          onKeyUp?.(event);
        }}
        onBlur={(event) => {
          setCapsLock(false);
          onBlur?.(event);
        }}
      />
      {capsLock && (
        <p id={capsId} role="status" className="mt-1 text-xs text-danger-content">
          {t('password.capsLock')}
        </p>
      )}
    </>
  );
}
