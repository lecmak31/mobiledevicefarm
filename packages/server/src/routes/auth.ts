import type { FastifyPluginAsync } from 'fastify';
import {
  loginUser,
  registerUser,
  refreshAccessToken,
  changeOwnPassword,
  redeemResetCode,
  requestEmailResetCode,
  AuthError,
  passwordPolicyError,
} from '../services/auth.service.js';
import { writeAuditLog } from '../services/audit.service.js';
import { releaseSessionsForUser } from '../services/session-teardown.service.js';
import { getSetting } from '../services/settings.service.js';
import { emailEnabled, sendMail } from '../services/mailer.js';
import { authenticate, getClientIp } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { forbidRoleGrant } from './users.js';
import {
  loginSchema,
  registerSchema,
  signupSchema,
  changePasswordSchema,
  resetPasswordSchema,
  forgotPasswordSchema,
  ROLE_PERMISSIONS,
  checkAdminPassword,
} from '@mdf/shared';
import type { UserRole } from '@mdf/shared';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { env } from '../config/env.js';
import { eq } from 'drizzle-orm';

/**
 * Tight limit for credential endpoints (login, reset) — production only.
 * Loose outside production (dev/tests), otherwise the test suite exhausts the
 * limit after ~10 logins and everything 429s. The global 1000/min still applies.
 */
const CREDENTIAL_RATE_LIMIT =
  process.env.NODE_ENV === 'production'
    ? { max: 10, timeWindow: '1 minute' }
    : { max: 100_000, timeWindow: '1 minute' };

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.COOKIE_SECURE, // true behind TLS (COOKIE_SECURE=true)
  sameSite: 'lax' as const,
  path: '/api/v1/auth',
  maxAge: 7 * 24 * 60 * 60, // 7 days in seconds
};

/** Matches the default TTL of `issueResetCode` — kept next to the email body. */
const RESET_CODE_TTL_MINUTES = 60;

/** Simple, readable HTML body for the reset-code email. No images or links. */
function buildResetEmail(name: string, code: string): string {
  const safeName = name.replace(/[<>&]/g, '');
  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.5">',
    `<p>Cześć ${safeName},</p>`,
    '<p>Ktoś poprosił o reset hasła do Mobile Device Farm. Wpisz ten kod na ekranie logowania, w sekcji „Nie pamiętasz hasła?":</p>',
    `<p style="font-size:22px;font-weight:bold;letter-spacing:2px;margin:16px 0">${code}</p>`,
    `<p>Kod jest ważny ${RESET_CODE_TTL_MINUTES} minut i można go użyć jeden raz.</p>`,
    '<p style="color:#666">Jeśli to nie Ty prosiłeś o reset, zignoruj tę wiadomość — hasło pozostaje bez zmian.</p>',
    '</div>',
  ].join('');
}

const authRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * POST /api/v1/auth/register — creates an account.
   *
   * The route is closed. Open registration meant anyone who could reach the
   * server would create an account and acquire any phone the same minute — new
   * accounts got a role with control permission.
   *
   * An admin creates the account, choosing role and team. With no role given,
   * the lowest applies: `viewer` sees the list and nothing more. Raising
   * permissions must be a deliberate decision, not the result of omitting a field.
   *
   * The password is temporary — the account is created with a forced change on
   * first login, since a password set by someone else is known to at least that person.
   */
  fastify.post(
    '/register',
    { preHandler: [authenticate, requirePermission('user:manage')] },
    async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        code: 'validation_failed',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const { role, teamId } = (request.body ?? {}) as {
        role?: string;
        teamId?: string | null;
      };

      if (role && !(role in ROLE_PERMISSIONS)) {
        return reply.status(400).send({ error: 'Nieznana rola', code: 'unknown_role' });
      }
      // The route needs user:manage (admins); the super-admin role needs a super-admin.
      const deniedRole = forbidRoleGrant(request.user!.role, role);
      if (deniedRole) return reply.status(403).send(deniedRole);

      const user = await registerUser(
        parsed.data.email,
        parsed.data.name,
        parsed.data.password,
        (role as UserRole) ?? 'viewer',
        true
      );

      if (teamId) {
        await db.update(users).set({ teamId }).where(eq(users.id, user.id));
      }

      await writeAuditLog({
        userId: user.id,
        userEmail: user.email,
        action: 'user.register',
        resourceType: 'user',
        resourceId: user.id,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.status(201).send({
        message: 'User registered successfully',
        user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.status(err.statusCode).send(err.toBody());
      }
      throw err;
    }
  });

  /**
   * POST /api/v1/auth/signup — self-registration.
   *
   * Separate from `/register` because they're two different actions. An admin
   * creates an account for someone else: picks role and team, and the password
   * is temporary, so the account is created with a forced change. Here a person
   * creates their own account: they set the password themselves, so there's
   * nothing to force, and they don't pick a role — they get the default.
   *
   * The route is open on purpose, and that's a decision about consequences:
   * whoever can reach the farm can create an account and acquire a phone. The
   * farm sits on the local network behind a certificate, and its whole point is
   * that someone gets an address, logs in and uses it — without waiting for an
   * admin to add them.
   */
  fastify.post(
    '/signup',
    {
      schema: {
        summary: 'Create account',
        body: {
          type: 'object',
          required: ['email', 'name', 'password'],
          properties: {
            email: { type: 'string', format: 'email' },
            name: { type: 'string', description: 'Name used to log in' },
            password: { type: 'string', minLength: 8 },
          },
        },
      },
    },
    async (request, reply) => {
      /*
        The check lives HERE, not just in hiding the link on the login screen.
        A hidden button is no safeguard — this route can be called directly,
        with a single command, without any browser.
      */
      if ((await getSetting('auth.signup.enabled')) !== true) {
        return reply.status(403).send({
          error: 'Zakładanie kont jest wyłączone — poproś administratora farmy',
          code: 'signup_disabled',
        });
      }

      // A weak password gets its own code (too short / too common), so the screen can
      // say what to fix instead of a generic "validation failed".
      const candidate = (request.body as { password?: unknown } | undefined)?.password;
      if (typeof candidate === 'string') {
        const weak = checkAdminPassword(candidate);
        if (weak) return reply.status(400).send(passwordPolicyError(candidate, weak).toBody());
      }

      const parsed = signupSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      try {
        // The defaults of `registerUser` are exactly what's needed here: role
        // `tester` and NO forced password change — the person signing up just
        // set the password themselves.
        const user = await registerUser(
          parsed.data.email,
          parsed.data.name,
          parsed.data.password
        );

        await writeAuditLog({
          userId: user.id,
          userEmail: user.email,
          action: 'user.signup',
          resourceType: 'user',
          resourceId: user.id,
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'],
        });

        return reply.status(201).send({ message: 'Account created', user });
      } catch (err) {
        if (err instanceof AuthError) {
          return reply.status(err.statusCode).send(err.toBody());
        }
        throw err;
      }
    }
  );

  // POST /api/v1/auth/login
  fastify.post(
    '/login',
    {
      // Tighter than the global 1000/min — this is a credential endpoint (password guessing).
      config: { rateLimit: CREDENTIAL_RATE_LIMIT },
      schema: {
        summary: 'Log in',
        description:
          'Returns a short-lived session token. For scripts and CI, use an ' +
          'API token from `POST /user/tokens` instead.',
        body: {
          type: 'object',
          required: ['password'],
          properties: {
            login: { type: 'string', description: 'Username or email address' },
            email: { type: 'string', description: 'Fallback name for the `login` field' },
            password: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        code: 'validation_failed',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const result = await loginUser(parsed.data.login, parsed.data.password);

      await writeAuditLog({
        userId: result.user.id,
        userEmail: result.user.email,
        action: 'user.login',
        resourceType: 'user',
        resourceId: result.user.id,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      // Set refresh token as httpOnly cookie
      reply.setCookie(
        'mdf_refresh_token',
        result.refreshToken,
        REFRESH_COOKIE_OPTIONS
      );

      return reply.send({
        accessToken: result.accessToken,
        user: result.user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        await writeAuditLog({
          // The log keeps what was entered — name or address. Either one says
          // just as much about an attempt that failed.
          userEmail: parsed.data.login,
          action: 'user.login.failed',
          details: { reason: err.message },
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'],
        });
        return reply.status(err.statusCode).send(err.toBody());
      }
      throw err;
    }
  });

  /**
   * POST /api/v1/auth/forgot-password — self-service: sends a one-time reset
   * code to the email given at login.
   *
   * Always returns 200 with a uniform message, regardless of whether the
   * address exists or email is configured at all — otherwise the endpoint would
   * be an oracle for "does this email have an account". The code is issued and
   * sent in the background; a send failure is swallowed quietly (it stays in
   * server logs, not the response). With email disabled, reset still works via
   * a code from an admin.
   */
  fastify.post(
    '/forgot-password',
    { config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      const parsed = forgotPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const response = {
        message:
          'Jeśli konto z tym adresem istnieje, wysłaliśmy na nie kod resetu hasła.',
      };

      // Email disabled — nothing to send, but we don't reveal that.
      if (!emailEnabled()) {
        return reply.send(response);
      }

      try {
        const result = await requestEmailResetCode(parsed.data.email);
        if (result) {
          await sendMail(
            result.email,
            'Kod resetu hasła — Mobile Device Farm',
            buildResetEmail(result.name, result.code)
          );
          await writeAuditLog({
            userEmail: result.email,
            action: 'user.password.reset.email_sent',
            ipAddress: getClientIp(request),
            userAgent: request.headers['user-agent'],
          });
        }
      } catch (err) {
        // Don't break the response — log it and return the same 200.
        request.log.error({ err }, 'Failed to send password reset code by email');
      }

      return reply.send(response);
    }
  );

  // POST /api/v1/auth/reset-password — reset via one-time code at login (code
  // from the email or handed over by an admin out of band). Public, tight rate
  // limit, UNIFORM error (doesn't reveal whether the login exists).
  fastify.post(
    '/reset-password',
    { config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      const parsed = resetPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        await redeemResetCode(parsed.data.login, parsed.data.code, parsed.data.newPassword);
        await writeAuditLog({
          userEmail: parsed.data.login,
          action: 'user.password.reset.self',
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'],
        });
        return reply.send({ message: 'Hasło zresetowane — zaloguj się nowym hasłem.' });
      } catch (err) {
        if (err instanceof AuthError) {
          await writeAuditLog({
            userEmail: parsed.data.login,
            action: 'user.password.reset.failed',
            details: { reason: err.message },
            ipAddress: getClientIp(request),
            userAgent: request.headers['user-agent'],
          });
          return reply.status(err.statusCode).send(err.toBody());
        }
        throw err;
      }
    }
  );

  // POST /api/v1/auth/change-password
  fastify.post(
    '/change-password',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = changePasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      try {
        const result = await changeOwnPassword(
          request.user!.sub,
          parsed.data.currentPassword,
          parsed.data.newPassword
        );

        // Fresh tokens: the old one would still carry the lock flag.
        reply.setCookie('mdf_refresh_token', result.refreshToken, REFRESH_COOKIE_OPTIONS);

        await writeAuditLog({
          userId: request.user!.sub,
          userEmail: request.user!.email,
          action: 'user.password.change',
          resourceType: 'user',
          resourceId: request.user!.sub,
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'],
        });

        return reply.send(result);
      } catch (err) {
        if (err instanceof AuthError) {
          return reply.status(err.statusCode).send(err.toBody());
        }
        throw err;
      }
    }
  );

  // POST /api/v1/auth/refresh
  fastify.post('/refresh', async (request, reply) => {
    const refreshToken = request.cookies?.mdf_refresh_token;

    if (!refreshToken) {
      return reply.status(401).send({ error: 'No refresh token provided', code: 'no_refresh_token' });
    }

    try {
      const result = await refreshAccessToken(refreshToken);
      return reply.send(result);
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.status(err.statusCode).send(err.toBody());
      }
      // JWT verification error
      return reply.status(401).send({ error: 'Invalid refresh token', code: 'invalid_refresh_token' });
    }
  });

  // POST /api/v1/auth/logout
  fastify.post('/logout', async (request, reply) => {
    reply.clearCookie('mdf_refresh_token', {
      path: '/api/v1/auth',
    });

    // Try to log who logged out
    try {
      const authHeader = request.headers.authorization;
      const token = authHeader?.startsWith('Bearer ')
        ? authHeader.slice(7)
        : request.cookies?.mdf_access_token;

      if (token) {
        const { verifyToken } = await import('../services/auth.service.js');
        const payload = verifyToken(token);
        await writeAuditLog({
          userId: payload.sub,
          userEmail: payload.email,
          action: 'user.logout',
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'],
        });
        // Give back any phone this person was still holding, so logging out
        // doesn't leave a device "busy by me" until the idle timeout. Awaited so
        // an immediate re-login finds the device free, not stuck.
        await releaseSessionsForUser(payload.sub).catch(() => {});
      }
    } catch {
      // Ignore — token might be expired
    }

    return reply.send({ message: 'Logged out successfully' });
  });

  // GET /api/v1/auth/me — requires authentication
  fastify.get(
    '/me',
    { preHandler: authenticate },
    async (request, reply) => {
      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          teamId: users.teamId,
          isActive: users.isActive,
          mustChangePassword: users.mustChangePassword,
          lastLoginAt: users.lastLoginAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, request.user!.sub))
        .limit(1);

      if (!user) {
        return reply.status(404).send({ error: 'User not found', code: 'user_not_found' });
      }

      return reply.send({ user });
    }
  );
};

export default authRoutes;
