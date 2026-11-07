import * as argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { or, eq, and, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users, accessTokens, passwordResetTokens } from '../db/schema.js';
import { env } from '../config/env.js';
import type { UserRole } from '@mdf/shared';
import { checkAdminPassword, MIN_ADMIN_PASSWORD_LENGTH } from '@mdf/shared';

export interface JwtPayload {
  sub: string; // user id
  email: string;
  role: UserRole;
  /**
   * When true, the token authorizes only a password change. The flag lives in
   * the token so the guard needn't query the DB on every request; after a
   * password change new tokens are issued, so it never goes stale.
   */
  mustChangePassword?: boolean;
  /**
   * Password "epoch" (unix, seconds) at token issue = `users.passwordChangedAt`.
   * The guard rejects a token older than the account's current epoch, so a
   * password change/reset instantly invalidates already-issued JWTs. Absent (an
   * old token from before this was deployed) = no check (grace).
   */
  pca?: number;
  /**
   * Set only on API-token authentication. Lets us refuse operations an
   * automation shouldn't perform — in particular, managing the tokens themselves.
   */
  viaApiToken?: boolean;
}

/** Account password epoch in seconds (for the `pca` claim). */
function epochOf(passwordChangedAt: Date): number {
  return Math.floor(passwordChangedAt.getTime() / 1000);
}

/**
 * A short-TTL per-user cache of the password epoch. Closes the window in which
 * an already-issued access token kept working after a password change, without
 * a DB read on EVERY request. A single control server → consistent; a password
 * change updates the entry immediately.
 */
const EPOCH_TTL_MS = 30_000;
const epochCache = new Map<string, { epoch: number; at: number }>();

export async function getPasswordEpoch(userId: string): Promise<number | null> {
  const hit = epochCache.get(userId);
  if (hit && Date.now() - hit.at < EPOCH_TTL_MS) return hit.epoch;
  const [u] = await db
    .select({ pca: users.passwordChangedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return null;
  const epoch = epochOf(u.pca);
  epochCache.set(userId, { epoch, at: Date.now() });
  return epoch;
}

export function bumpPasswordEpoch(userId: string, when: Date): void {
  epochCache.set(userId, { epoch: epochOf(when), at: Date.now() });
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
    mustChangePassword: boolean;
  };
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });
}

export async function verifyPassword(
  hash: string,
  password: string
): Promise<boolean> {
  return argon2.verify(hash, password);
}

/** Parse duration string like '15m', '7d' to seconds */
function parseDuration(duration: string): number {
  const match = duration.match(/^(\d+)([smhd])$/);
  if (!match) return 900; // default 15 min
  const value = parseInt(match[1], 10);
  const unit = match[2];
  switch (unit) {
    case 's': return value;
    case 'm': return value * 60;
    case 'h': return value * 3600;
    case 'd': return value * 86400;
    default: return 900;
  }
}

export function generateAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, env.AUTH_SECRET, {
    expiresIn: parseDuration(env.JWT_ACCESS_TOKEN_EXPIRY),
    issuer: 'mobiledevicefarm',
  });
}

export function generateRefreshToken(payload: JwtPayload): string {
  return jwt.sign(payload, env.AUTH_SECRET, {
    expiresIn: parseDuration(env.JWT_REFRESH_TOKEN_EXPIRY),
    issuer: 'mobiledevicefarm',
  });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.AUTH_SECRET, {
    issuer: 'mobiledevicefarm',
  }) as JwtPayload;
}

export async function registerUser(
  email: string,
  name: string,
  password: string,
  role: UserRole = 'tester',
  mustChangePassword = false
) {
  /*
    Both the email and the name must be free, since both can be used to log in.
    We check them separately so we can say which one is taken — "something is
    taken" forces guessing while signing up.
  */
  const [takenAddress] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (takenAddress) {
    throw new AuthError('User with this email already exists', 409, 'email_taken');
  }

  const [takenName] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.name, name))
    .limit(1);

  if (takenName) {
    throw new AuthError('Ta nazwa jest już zajęta', 409, 'name_taken');
  }

  const passwordHash = await hashPassword(password);
  const now = new Date();

  const [user] = await db
    .insert(users)
    .values({
      email,
      name,
      passwordHash,
      authProvider: 'local',
      role,
      isActive: true,
      mustChangePassword,
      createdAt: now,
      updatedAt: now,
    })
    .returning({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    });

  return user;
}

/**
 * Log in with a name or an email address.
 *
 * A person needn't remember which they registered with — they give one field,
 * and the server checks both columns. Both are unique (the name has a DB
 * uniqueness constraint), so there's no chance of hitting two accounts.
 *
 * The error message stays the same for both cases: distinguishing "no such
 * account" from "wrong password" tells a stranger which names exist.
 */
export async function loginUser(
  login: string,
  password: string
): Promise<AuthResult> {
  const wanted = login.trim();
  const [user] = await db
    .select()
    .from(users)
    .where(or(eq(users.email, wanted), eq(users.name, wanted)))
    .limit(1);

  if (!user) {
    throw new AuthError('Invalid email or password', 401, 'invalid_credentials');
  }

  if (!user.passwordHash) {
    throw new AuthError(
      'This account uses external authentication (LDAP/OAuth)',
      400,
      'external_auth_account'
    );
  }

  const valid = await verifyPassword(user.passwordHash, password);
  if (!valid) {
    throw new AuthError('Invalid email or password', 401, 'invalid_credentials');
  }

  /**
   * We detect a disabled account ONLY after verifying the password.
   *
   * This response used to come before verification, so anyone could supply any
   * password and, from the 403, learn that the address exists on the farm. Now,
   * without knowing the password, the response is identical to one for an
   * address that doesn't exist — and someone who does know the password gets a
   * concrete reason instead of a misleading "wrong password".
   */
  if (!user.isActive) {
    throw new AuthError('Account is deactivated', 403, 'account_deactivated');
  }

  // Update last login
  await db
    .update(users)
    .set({ lastLoginAt: new Date() })
    .where(eq(users.id, user.id));

  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    role: user.role as UserRole,
    mustChangePassword: user.mustChangePassword,
    pca: epochOf(user.passwordChangedAt),
  };

  return {
    accessToken: generateAccessToken(payload),
    refreshToken: generateRefreshToken(payload),
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
    },
  };
}

export async function refreshAccessToken(
  refreshToken: string
): Promise<{ accessToken: string }> {
  const payload = verifyToken(refreshToken);

  // Verify user still exists and is active
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      passwordChangedAt: users.passwordChangedAt,
    })
    .from(users)
    .where(eq(users.id, payload.sub))
    .limit(1);

  if (!user || !user.isActive) {
    throw new AuthError('User not found or deactivated', 401, 'account_unavailable');
  }

  // A refresh on an old token (from before the password change) must not revive the session.
  if (payload.pca !== undefined && payload.pca < epochOf(user.passwordChangedAt)) {
    throw new AuthError('Session expired, please log in again', 401, 'session_expired');
  }

  const newPayload: JwtPayload = {
    sub: user.id,
    email: user.email,
    role: user.role as UserRole,
    mustChangePassword: user.mustChangePassword,
    pca: epochOf(user.passwordChangedAt),
  };

  return { accessToken: generateAccessToken(newPayload) };
}

export async function validateApiToken(
  token: string
): Promise<JwtPayload | null> {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const [record] = await db
    .select({
      userId: accessTokens.userId,
      expiresAt: accessTokens.expiresAt,
    })
    .from(accessTokens)
    .where(eq(accessTokens.tokenHash, tokenHash))
    .limit(1);

  if (!record) return null;
  if (record.expiresAt && record.expiresAt < new Date()) return null;

  // Update last used
  await db
    .update(accessTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(accessTokens.tokenHash, tokenHash));

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .where(eq(users.id, record.userId))
    .limit(1);

  if (!user || !user.isActive) return null;

  return {
    sub: user.id,
    email: user.email,
    role: user.role as UserRole,
    // An API token must not bypass a forced password change. Without this, an
    // account blocked in the UI would keep working via a previously issued token.
    mustChangePassword: user.mustChangePassword,
    viaApiToken: true,
  };
}

export type ErrorParams = Record<string, string | number>;

/** `code` (+ `params`) lets the UI translate the refusal instead of showing `message` verbatim. */
export class AuthError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code?: string,
    public params?: ErrorParams
  ) {
    super(message);
    this.name = 'AuthError';
  }

  /** Response body: `error` stays for older clients, `code`/`params` only when set. */
  toBody(): { error: string; code?: string; params?: ErrorParams } {
    return {
      error: this.message,
      ...(this.code ? { code: this.code } : {}),
      ...(this.params ? { params: this.params } : {}),
    };
  }
}

/** Maps a `checkAdminPassword` rejection to a code; the order mirrors its checks. */
export function passwordPolicyError(password: string, reason: string): AuthError {
  if (!password) return new AuthError(reason, 400, 'password_empty');
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return new AuthError(reason, 400, 'password_too_short', { minLength: MIN_ADMIN_PASSWORD_LENGTH });
  }
  return new AuthError(reason, 400, 'password_too_common');
}

/**
 * Change your own password. Lifts the forced-change block and issues fresh
 * tokens — the old token would still carry the flag, so without this the user
 * would change the password and remain blocked.
 */
export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<AuthResult> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user || !user.passwordHash) {
    throw new AuthError('Nie można zmienić hasła dla tego konta', 400, 'password_change_unavailable');
  }

  const valid = await verifyPassword(user.passwordHash, currentPassword);
  if (!valid) {
    throw new AuthError('Obecne hasło jest nieprawidłowe', 401, 'wrong_current_password');
  }

  if (currentPassword === newPassword) {
    throw new AuthError('Nowe hasło musi różnić się od obecnego', 400, 'password_unchanged');
  }

  const reason = checkAdminPassword(newPassword);
  if (reason) {
    throw passwordPolicyError(newPassword, reason);
  }

  const passwordHash = await hashPassword(newPassword);
  const now = new Date();
  await db
    .update(users)
    .set({ passwordHash, mustChangePassword: false, passwordChangedAt: now, updatedAt: now })
    .where(eq(users.id, userId));
  // A new epoch = immediate invalidation of other sessions (old JWTs < now).
  bumpPasswordEpoch(userId, now);

  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    role: user.role as UserRole,
    mustChangePassword: false,
    pca: epochOf(now),
  };

  return {
    accessToken: generateAccessToken(payload),
    refreshToken: generateRefreshToken(payload),
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      mustChangePassword: false,
    },
  };
}

/**
 * An admin issues a one-time reset CODE (no email — handed over out of band).
 * Only the hash lands in the DB; the account's earlier unused codes are deleted.
 * Returns the code ONCE.
 */
export async function issueResetCode(userId: string, ttlMinutes = 60): Promise<string> {
  const code = crypto.randomBytes(8).toString('hex'); // 16 hex chars, to type out
  const tokenHash = crypto.createHash('sha256').update(code).digest('hex');
  await db
    .delete(passwordResetTokens)
    .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
  await db.insert(passwordResetTokens).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
  });
  return code;
}

/**
 * The self-service email-reset variant: finds the account by EMAIL (the field a
 * person enters at login) and — if it's local and active — issues a code.
 * Returns `null` when there's no account; the caller returns 200 either way, so
 * we don't reveal whether the address exists. We log the code NOWHERE.
 */
export async function requestEmailResetCode(
  email: string,
  ttlMinutes = 60
): Promise<{ code: string; name: string; email: string } | null> {
  const wanted = email.trim();
  if (!wanted) return null;
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, wanted))
    .limit(1);
  // Only local (password) and active accounts — for the rest we quietly do nothing.
  if (!user || !user.passwordHash || !user.isActive) return null;
  const code = await issueResetCode(user.id, ttlMinutes);
  return { code, name: user.name, email: user.email };
}

/**
 * Reset the password with a one-time code at login. The error is UNIFORM (it
 * doesn't reveal whether the login exists). The code is single-use +
 * short-lived, marked used atomically in a transaction; after the reset a new
 * password epoch kills the old sessions.
 */
export async function redeemResetCode(
  login: string,
  code: string,
  newPassword: string
): Promise<void> {
  const generic = () => new AuthError('Nieprawidłowy login lub kod resetu', 400, 'invalid_reset_code');
  const wanted = login.trim();
  const [user] = await db
    .select()
    .from(users)
    .where(or(eq(users.email, wanted), eq(users.name, wanted)))
    .limit(1);
  if (!user || !user.passwordHash || !user.isActive) throw generic();

  const tokenHash = crypto.createHash('sha256').update(code).digest('hex');
  const now = new Date();
  const ok = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(passwordResetTokens)
      .where(and(
        eq(passwordResetTokens.userId, user.id),
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
      ))
      .limit(1);
    if (!row || row.expiresAt < now) return false;
    await tx.update(passwordResetTokens).set({ usedAt: now }).where(eq(passwordResetTokens.id, row.id));
    const passwordHash = await hashPassword(newPassword);
    await tx
      .update(users)
      .set({ passwordHash, mustChangePassword: false, passwordChangedAt: now, updatedAt: now })
      .where(eq(users.id, user.id));
    return true;
  });
  if (!ok) throw generic();
  bumpPasswordEpoch(user.id, now);
}

/** API token prefix — makes the secret easy to recognize in logs and reports. */
export const API_TOKEN_PREFIX = 'mdf_';

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Issues an API token.
 *
 * We return the secret ONLY NOW — only its hash lands in the DB. A token the
 * user loses is unrecoverable and a new one must be issued; being able to view
 * it later would mean a DB leak is a leak of every token.
 */
export async function issueApiToken(
  userId: string,
  title: string,
  expiresAt: Date | null
): Promise<{ id: string; token: string; createdAt: Date }> {
  const secret = crypto.randomBytes(32).toString('base64url');
  const token = `${API_TOKEN_PREFIX}${secret}`;

  const [record] = await db
    .insert(accessTokens)
    .values({
      userId,
      title,
      tokenHash: hashApiToken(token),
      expiresAt,
    })
    .returning({ id: accessTokens.id, createdAt: accessTokens.createdAt });

  return { id: record.id, token, createdAt: record.createdAt };
}
