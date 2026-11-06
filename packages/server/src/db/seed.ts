import { db } from './client.js';
import { users } from './schema.js';
import { registerUser } from '../services/auth.service.js';
import { env } from '../config/env.js';
import { checkAdminPassword } from '@mdf/shared';
import { sql } from 'drizzle-orm';

/**
 * Creates the admin account on first startup, when the database is empty.
 *
 * This account has ADB access to the physical phones, so the password from the
 * config must not be a default or a weak one. The server refuses to start rather
 * than create an account whose password matches the example .env — silently
 * allowing it would mean the farm is wide open to anyone who has seen the repo.
 *
 * Even a valid password is treated as one-time: the account is created with the
 * mustChangePassword flag, because the password from the config file is known to
 * everyone with access to the deployment.
 */
export async function seedAdminUser(
  /**
   * We pass the password as a parameter (defaulting to the config), so the test
   * doesn't depend on whether the runner has a .env file on disk. Before loadEnv
   * started reading the root .env, such a test passed by accident — because the
   * config never reached it anyway.
   */
  adminPassword: string = env.ADMIN_PASSWORD
) {
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users);

  if (count > 0) return;

  const reason = checkAdminPassword(adminPassword);
  if (reason) {
    throw new Error(
      [
        `Nie można założyć konta administratora: ${reason.toLowerCase()}.`,
        '',
        'Ustaw ADMIN_PASSWORD w .env na własne, mocne hasło i uruchom ponownie.',
        'Konto powstanie z wymuszoną zmianą hasła przy pierwszym logowaniu.',
      ].join('\n')
    );
  }

  await registerUser(
    env.ADMIN_EMAIL,
    env.ADMIN_NAME,
    adminPassword,
    'super-admin',
    true
  );

  console.log(
    `Created admin account: ${env.ADMIN_EMAIL} ` +
      '(password change required on first login)'
  );
}
