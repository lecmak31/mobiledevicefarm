import type { FastifyPluginAsync } from 'fastify';
import { buildInfo } from '../build-info.js';
import { getSetting } from '../services/settings.service.js';
import { emailEnabled } from '../services/mailer.js';

/**
 * What the farm says about itself without logging in.
 *
 * Two things a person must see before typing a password:
 *
 * - **version** — because a "doesn't work" report without a version starts with
 *   a question the reporter usually can't answer. The same version then sits in
 *   the bar after login, so you don't have to log out to read it;
 * - **announcement** — planned work, downtime, a notice. Someone who just hit a
 *   farm taken down for maintenance should learn it from the login screen, not
 *   from a failed attempt.
 *
 * The route is public by design. `/healthz` already exposes the version and
 * commit hash, so no secret is lost here, and the announcement is by definition
 * meant to be read by unauthenticated users. A disabled announcement isn't
 * returned at all — no reason to show the world text prepared for a future break.
 */

export type MessageLevel = 'info' | 'warning' | 'critical';

export interface PublicInfo {
  version: string;
  commit: string;
  builtAt: string | null;
  announcement: { text: string; level: MessageLevel } | null;
  /**
   * Whether the login screen should offer signing up. The actual refusal lives
   * in the signup route anyway — this is purely UI tidiness, so we don't offer
   * something that would end in an error.
   */
  signupOpen: boolean;
  /**
   * Custom label for the identifier field ("Name") on the login screen.
   * Empty = use the built-in, localized name.
   */
  identifierLabel: string;
  /**
   * Whether the login screen should offer emailing a reset code. When mail isn't
   * configured, reset still works via an admin-issued code — so this is just UI
   * tidiness, to avoid offering a send that won't arrive.
   */
  emailResetEnabled: boolean;
}

const publicInfoRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/info', async (_request, reply) => {
    const [enabled, content, level, signupOpen, label] = await Promise.all([
      getSetting('announcement.enabled'),
      getSetting('announcement.text'),
      getSetting('announcement.level'),
      getSetting('auth.signup.enabled'),
      getSetting('auth.identifierLabel'),
    ]);

    const contentText = String(content).trim();

    const response: PublicInfo = {
      version: buildInfo.version,
      commit: buildInfo.commit,
      builtAt: buildInfo.builtAt,
      signupOpen: signupOpen === true,
      identifierLabel: String(label ?? '').trim(),
      emailResetEnabled: emailEnabled(),
      // The toggle and the text are separate, so an enabled announcement with no
      // text is possible — and means "nothing to say", not "an empty bar".
      announcement:
        enabled === true && contentText
          ? { text: contentText, level: level as MessageLevel }
          : null,
    };

    return reply.send(response);
  });
};

export default publicInfoRoutes;
