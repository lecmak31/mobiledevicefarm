import type { useT } from './i18n/index.js';

/** Validation details must not disappear behind a generic "Validation failed". */
export function describeFormError(
  error: unknown,
  t: ReturnType<typeof useT>,
  fields: Record<string, string>,
  fallback: string
): string {
  if (!(error instanceof Error)) return fallback;
  const body = 'body' in error ? error.body : undefined;
  if (body && typeof body === 'object' && 'details' in body) {
    const details = body.details;
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      const messages = Object.entries(details).flatMap(([field, errors]) => {
        if (!Array.isArray(errors)) return [];
        return errors.filter((b): b is string => typeof b === 'string').map((msg) => {
          const minimum = msg.match(/^String must contain at least (\d+) character\(s\)$/);
          const maximum = msg.match(/^String must contain at most (\d+) character\(s\)$/);
          const description = minimum
            ? t('validation.minLength', { min: minimum[1] })
            : maximum
              ? t('validation.maxLength', { max: maximum[1] })
              : msg === 'Required'
                ? t('validation.required')
                : msg === 'Invalid email'
                  ? t('validation.email')
                  : msg;
          return `${fields[field] ?? t('validation.field')}: ${description}`;
        });
      });
      if (messages.length) return messages.join('\n');
    }
  }

  switch (error.message) {
    case 'Validation failed': return t('validation.failed');
    case 'Authentication required': return t('validation.authRequired');
    case 'Invalid email or password': return t('login.failed');
    case 'Obecne hasło jest nieprawidłowe': return t('password.currentIncorrect');
    case 'Nowe hasło musi różnić się od obecnego': return t('password.mustDiffer');
    case 'Hasło jest zbyt oczywiste': return t('password.tooObvious');
    default: return error.message || fallback;
  }
}
