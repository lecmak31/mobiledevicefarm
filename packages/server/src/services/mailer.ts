import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import { env } from '../config/env.js';

/**
 * A minimal dependency-free SMTP client. It targets a typical internal relay
 * (e.g. `smtp.example.internal:25`, no authentication and no TLS). It also handles
 * optional `AUTH LOGIN` and direct TLS (`SMTP_USE_TLS=true`) in case the relay
 * requires it. We deliberately do NOT do STARTTLS — a relay on plain port 25
 * doesn't need it.
 */

/** Email is only enabled once we know the host and the sender. */
export function emailEnabled(): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_FROM);
}

function localHostname(): string {
  // EHLO must give some name; the machine name is enough for the relay.
  return os.hostname() || 'mobiledevicefarm';
}

/** Encodes the subject as a MIME encoded-word so non-ASCII characters survive. */
function encodeSubject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  return `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
}

function buildMessage(to: string, subject: string, html: string): string {
  const headers = [
    `From: ${env.SMTP_FROM}`,
    `To: ${to}`,
    `Subject: ${encodeSubject(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ].join('\r\n');
  // Line-ending normalization + dot-stuffing (a lone-dot line ends DATA).
  const body = html.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
  return `${headers}\r\n\r\n${body}`;
}

/**
 * Sends a single email. Throws when email is disabled or the relay replies with
 * an error — the caller (password reset) is meant to catch it and return 200
 * anyway, so as not to reveal whether an account exists.
 */
export async function sendMail(to: string, subject: string, html: string): Promise<void> {
  if (!emailEnabled()) {
    throw new Error('Email sending is disabled (no SMTP_HOST/SMTP_FROM)');
  }

  const socket = env.SMTP_USE_TLS
    ? tls.connect({ host: env.SMTP_HOST, port: env.SMTP_PORT, servername: env.SMTP_HOST })
    : net.connect({ host: env.SMTP_HOST, port: env.SMTP_PORT });
  socket.setEncoding('utf8');
  socket.setTimeout(15_000);

  // Waits for a complete SMTP reply (handles a multi-line "250-…").
  const expectCodes = (codes: number[]): Promise<void> =>
    new Promise((resolve, reject) => {
      let buf = '';
      const cleanup = () => {
        socket.off('data', onData);
        socket.off('error', onErr);
        socket.off('timeout', onTimeout);
      };
      const onData = (d: string) => {
        buf += d;
        const lines = buf.split(/\r?\n/).filter(Boolean);
        const latest = lines[lines.length - 1];
        if (!latest || !/^\d{3}[ -]/.test(latest)) return;
        if (latest[3] === '-') return; // continuation, keep waiting
        cleanup();
        const code = Number.parseInt(latest.slice(0, 3), 10);
        if (codes.includes(code)) resolve();
        else reject(new Error(`SMTP rejected: ${latest}`));
      };
      const onErr = (e: Error) => {
        cleanup();
        reject(e);
      };
      const onTimeout = () => {
        cleanup();
        reject(new Error('SMTP: timed out'));
      };
      socket.on('data', onData);
      socket.once('error', onErr);
      socket.once('timeout', onTimeout);
    });

  const send = (line: string) => socket.write(`${line}\r\n`);

  try {
    await expectCodes([220]);
    send(`EHLO ${localHostname()}`);
    await expectCodes([250]);

    if (env.SMTP_USER && env.SMTP_PASSWORD) {
      send('AUTH LOGIN');
      await expectCodes([334]);
      send(Buffer.from(env.SMTP_USER, 'utf8').toString('base64'));
      await expectCodes([334]);
      send(Buffer.from(env.SMTP_PASSWORD, 'utf8').toString('base64'));
      await expectCodes([235]);
    }

    send(`MAIL FROM:<${env.SMTP_FROM}>`);
    await expectCodes([250]);
    send(`RCPT TO:<${to}>`);
    await expectCodes([250, 251]);
    send('DATA');
    await expectCodes([354]);

    socket.write(`${buildMessage(to, subject, html)}\r\n.\r\n`);
    await expectCodes([250]);

    send('QUIT');
  } finally {
    socket.end();
  }
}
