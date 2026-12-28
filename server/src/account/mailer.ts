/** Sends email through any mail server that speaks SMTP, which nearly all of them do. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { Counter } from '../limits.ts';

export interface Message {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: string; contentType: string }[];
}

export interface Mailer {
  /** outbox saves each email as a file instead of sending it. */
  kind: 'smtp' | 'outbox';
  send(message: Message): Promise<void>;
}

/** Shown to the traveller as it is. */
export class MailError extends Error {}

const DAY = 86_400_000;
const LOCAL = /^(localhost|127\.0\.0\.1|::1)$/;

/**
 * With SMTP_HOST set, emails go out. Without it they are saved in `outbox`, so
 * that everything can be tried on one computer. A public server passes no
 * outbox, because nobody would ever read those files.
 */
export function createMailer(env: Record<string, string | undefined>, outbox?: string): Mailer | undefined {
  const value = (name: string) => env[name]?.trim() || undefined;
  const host = value('SMTP_HOST');
  if (!host) return outbox ? outboxMailer(outbox) : undefined;

  const [port, user] = [Number(value('SMTP_PORT') ?? 465), value('SMTP_USER')];
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Set SMTP_PORT to a port number, such as 465.');
  const from = value('EMAIL_FROM') ?? user;
  if (!from?.includes('@')) throw new Error('Set EMAIL_FROM to the address that emails come from.');
  const most = Number(value('EMAIL_DAILY_LIMIT') ?? 250);
  if (!Number.isInteger(most) || most < 1) throw new Error('Set EMAIL_DAILY_LIMIT to a whole number.');
  // Gmail shows its app passwords with spaces that are not part of them.
  const pass = host === 'smtp.gmail.com' ? value('SMTP_PASSWORD')?.replace(/\s/g, '') : value('SMTP_PASSWORD');

  const transport = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465 && !LOCAL.test(host),
    ...(user ? { auth: { user, pass: pass ?? '' } } : {}),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  const today = new Counter(most, DAY);
  return {
    kind: 'smtp',
    async send(message) {
      if (today.take()) throw new MailError('No more emails can be sent today. Try again tomorrow.');
      try {
        await transport.sendMail({ ...message, from: sender(from) });
      } catch (error) {
        // The reason can name the mail account, so it goes to the server's log only.
        console.error(`An email could not be sent. ${(error as Error).message}`);
        throw new MailError('The email could not be sent. Try again in a few minutes.');
      }
    },
  };
}

const sender = (from: string) => (from.includes('<') ? from : { name: 'Door to Door', address: from });

function outboxMailer(folder: string): Mailer {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  return {
    kind: 'outbox',
    async send(message) {
      const { message: content } = await transport.sendMail({ ...message, from: sender('door-to-door@localhost') });
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')} ${message.subject.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60)}.eml`;
      writeFileSync(join(folder, name), content as Buffer, { mode: 0o600 });
      console.log(`Email is not set up, so this one was saved: ${join(folder, name)}`);
    },
  };
}
