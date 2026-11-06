import crypto from 'node:crypto';
import { getRedis } from '../messaging/redis.js';

/**
 * Access tickets for the screen stream.
 *
 * The provider listens on its own port and knows nothing about users or JWTs.
 * It used to let in anyone who knew the address and port — so the preview of a
 * company phone was open to the whole network.
 *
 * Rather than distribute the JWT secret to every provider (which may run on other
 * machines, and the secret also signs login tokens), the server issues a one-time
 * ticket and stores it in Redis, which both sides share anyway. The provider
 * consumes the ticket atomically and gets the serial from it — a ticket for one
 * device won't open the stream of another.
 */

const KEY_PREFIX = 'mdf:stream-ticket:';

/**
 * The ticket is short-lived: it only needs to last for one connection right after
 * it's issued, not sit in the browser history as a permanent key to the preview.
 */
const TICKET_TTL_SECONDS = 60;

export async function issueStreamTicket(serial: string): Promise<string> {
  const ticket = crypto.randomBytes(24).toString('base64url');
  await getRedis().set(`${KEY_PREFIX}${ticket}`, serial, 'EX', TICKET_TTL_SECONDS);
  return ticket;
}

/**
 * Consumes the ticket and returns the serial it granted access to. `GETDEL` reads
 * and deletes in one operation, so two concurrent connections can't use the same
 * ticket.
 */
export async function consumeStreamTicket(ticket: string): Promise<string | null> {
  if (!ticket) return null;
  return getRedis().getdel(`${KEY_PREFIX}${ticket}`);
}

export const __testing = { KEY_PREFIX, TICKET_TTL_SECONDS };
