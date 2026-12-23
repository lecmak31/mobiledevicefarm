import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

/**
 * Self-service reset over email: `POST /auth/forgot-password` sends a one-time
 * code to the address given at login.
 *
 * We test what's sensitive: resistance to enumeration (the same response for an
 * existing account and not), and that the code actually goes out by mail and
 * can reset the password. We stub the mailer — no real SMTP involved.
 */

// Mailer stub: forces "email enabled" and captures sent messages.
const { sendMailMock, emailEnabledMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn(async () => {}),
  emailEnabledMock: vi.fn(() => true),
}));
vi.mock('../src/services/mailer.js', () => ({
  emailEnabled: emailEnabledMock,
  sendMail: sendMailMock,
}));

import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';

const NEW_PASSWORD = 'NoweHaslo2026Mocne';

describe('Password reset by email', () => {
  let app: FastifyInstance;

  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });

  const forgot = (email: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/forgot-password', payload: { email } });
  const login = (login: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password } });
  const reset = (login: string, code: string, newPassword: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/reset-password', payload: { login, code, newPassword } });

  beforeEach(async () => {
    await resetDatabase();
    sendMailMock.mockClear();
    emailEnabledMock.mockReturnValue(true);
    await createUser({ email: 'ola@example.com', name: 'ola', password: 'startoweHaslo' });
  });

  it('sends a code to an existing address and the code can set a new password', async () => {
    const res = await forgot('ola@example.com');
    expect(res.statusCode).toBe(200);
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    const [to, , html] = sendMailMock.mock.calls[0];
    expect(to).toBe('ola@example.com');
    const code = String(html).match(/\b[0-9a-f]{16}\b/)?.[0];
    expect(code).toBeTruthy();

    expect((await reset('ola', code!, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await login('ola', NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('does not reveal whether the address has an account - an unknown address gets the same response and nothing is sent', async () => {
    const known = await forgot('ola@example.com');
    sendMailMock.mockClear();
    const unknown = await forgot('nikt@example.com');
    expect(unknown.statusCode).toBe(200);
    expect(JSON.parse(unknown.body).message).toBe(JSON.parse(known.body).message);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('when email is disabled - 200 without sending', async () => {
    emailEnabledMock.mockReturnValue(false);
    const res = await forgot('ola@example.com');
    expect(res.statusCode).toBe(200);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid address', async () => {
    expect((await forgot('to-nie-email')).statusCode).toBe(400);
  });
});
