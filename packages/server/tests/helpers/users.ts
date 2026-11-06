import { eq } from 'drizzle-orm';
import type { UserRole } from '@mdf/shared';
import { db } from '../../src/db/client.js';
import { users } from '../../src/db/schema.js';
import { registerUser } from '../../src/services/auth.service.js';

/**
 * Creates an account for a test.
 *
 * The `/auth/register` route is closed to admins, so tests that need an
 * ordinary user create one via the service. The password goes through the same
 * path as in production (real hashing), and `mustChangePassword` is turned off
 * — otherwise every login in a test would end in a redirect to change the
 * password.
 */
export async function createUser(
  payload: { email: string; name: string; password: string },
  opts: { role?: UserRole; teamId?: string; isActive?: boolean } = {}
) {
  // Calling this twice for the same email is routine in tests: the "create and
  // log in again after a role change" pattern calls it twice. Previously the
  // second call went through the route and ended in a 409 the test silently
  // ignored.
  const [istniejacy] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, payload.email))
    .limit(1);

  if (istniejacy) {
    if (opts.teamId) {
      await db.update(users).set({ teamId: opts.teamId }).where(eq(users.id, istniejacy.id));
    }
    return istniejacy;
  }

  const user = await registerUser(
    payload.email,
    payload.name,
    payload.password,
    opts.role ?? 'tester',
    false
  );

  const zmiany: Record<string, unknown> = {};
  if (opts.teamId) zmiany.teamId = opts.teamId;
  // A disabled account is sometimes needed to test login — the service creates
  // only active ones, so we clear the flag after creation.
  if (opts.isActive === false) zmiany.isActive = false;

  if (Object.keys(zmiany).length > 0) {
    await db.update(users).set(zmiany).where(eq(users.id, user.id));
  }
  return user;
}
