import { z } from 'zod';
import { USER_ROLES, DEVICE_STATUSES, AUTH_PROVIDERS } from '../constants.js';

/**
 * Logging in with a name OR an address — in one field.
 *
 * Splitting this into two fields or guessing by the `@` sign would force a person
 * to remember how they registered. `login` accepts either, and the server checks
 * both itself.
 *
 * `email` stays as a fallback name: that's how older clients and tests call this
 * route, and rejecting them while adding registration would be a change nobody
 * asked for.
 */
export const loginSchema = z
  .object({
    login: z.string().min(2).max(255).optional(),
    email: z.string().min(2).max(255).optional(),
    password: z.string().min(8),
  })
  .refine((d) => Boolean(d.login ?? d.email), {
    message: 'Podaj nazwę albo adres e-mail',
    path: ['login'],
  })
  .transform((d) => ({ login: (d.login ?? d.email)!.trim(), password: d.password }));

/**
 * Registering your own account.
 *
 * The password is set by the registrant, so the account is NOT created with a
 * forced change — otherwise the first thing a new person would see is a request
 * to change a password they just came up with.
 */
/**
 * Password when CREATING/SETTING an account — a consistent policy (min 12 +
 * blocklist, `checkAdminPassword`). Earlier some paths accepted min 8 without the
 * blocklist, so passwords assigned by an admin were weaker than those changed by
 * the user. Note: we do NOT use this at LOGIN — old, shorter passwords must still
 * be able to log in (and be changed), not get locked out.
 */
export const strongPassword = z.string().max(128).superRefine((val, ctx) => {
  const reason = checkAdminPassword(val);
  if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason });
});

export const signupSchema = z.object({
  email: z.string().email(),
  name: z
    .string()
    .min(2)
    .max(64)
    // The name is used for logging in, so it must be unambiguous and typeable on
    // a phone keyboard. Spaces and decorative characters turn it into a puzzle.
    .regex(/^[a-zA-Z0-9._-]+$/, 'Dozwolone są litery, cyfry, kropka, kreska i podkreślenie'),
  // SELF-registration — the password is the registrant's choice; stays min 8 (as
  // before). The consistent, stronger policy (min 12 + blocklist) applies where
  // the password is assigned by SOMEONE ELSE: admin (register/set) and reset —
  // see `strongPassword`.
  password: z.string().min(8).max(128),
});

export const registerSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(255),
  password: strongPassword,
});

/**
 * Password assigned to someone by an administrator.
 *
 * The same length bound as everywhere else — a separate schema exists so the
 * route accepts only a password and nothing more.
 */
export const setPasswordSchema = z.object({
  password: strongPassword,
});

export const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(255),
  password: strongPassword.optional(),
  role: z.enum(USER_ROLES).default('tester'),
  teamId: z.string().uuid().nullable().optional(),
  authProvider: z.enum(AUTH_PROVIDERS).default('local'),
});

export const updateUserSchema = z.object({
  name: z.string().min(2).max(255).optional(),
  role: z.enum(USER_ROLES).optional(),
  teamId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});

export const deviceFilterSchema = z.object({
  status: z.enum(DEVICE_STATUSES).optional(),
  platform: z.enum(['android', 'ios']).optional(),
  model: z.string().optional(),
  manufacturer: z.string().optional(),
  minSdk: z.string().optional(),
  tags: z.array(z.string()).optional(),
  poolId: z.string().uuid().optional(),
});

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const auditQuerySchema = z.object({
  userId: z.string().uuid().optional(),
  action: z.string().optional(),
  resourceType: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...paginationSchema.shape,
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type SetPasswordInput = z.infer<typeof setPasswordSchema>;
export type SignupInput = z.infer<typeof signupSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type DeviceFilter = z.infer<typeof deviceFilterSchema>;
export type PaginationInput = z.infer<typeof paginationSchema>;
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/**
 * Obvious passwords — rejected regardless of length.
 *
 * The list is deliberately short: this is not a password-strength dictionary,
 * just a guard against values that end up in config by copying .env.example or
 * out of habit.
 */
export const OBVIOUS_PASSWORDS = new Set([
  'admin123456',
  'administrator',
  'password',
  'password123',
  'changeme',
  'changeit',
  'secret',
  'zaq12wsx',
  'qwerty123',
  '123456789012',
]);

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

/**
 * Validates a password for an account with administrative privileges.
 * Returns the reason for rejection, or null when the password is fine.
 */
export function checkAdminPassword(password: string): string | null {
  if (!password) return 'Hasło jest puste';
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `Hasło musi mieć co najmniej ${MIN_ADMIN_PASSWORD_LENGTH} znaków`;
  }
  if (OBVIOUS_PASSWORDS.has(password.toLowerCase())) {
    return 'Hasło jest zbyt oczywiste';
  }
  return null;
}

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(MIN_ADMIN_PASSWORD_LENGTH).max(128),
});

/** Password reset at login with a one-time code (no email — code from the admin). */
export const resetPasswordSchema = z.object({
  login: z.string().min(1).max(255),
  code: z.string().min(1).max(128),
  newPassword: strongPassword,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Request a reset code by email (self-service at login). */
export const forgotPasswordSchema = z.object({
  email: z.string().email().max(255),
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
