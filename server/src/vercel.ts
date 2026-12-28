/**
 * The app as one Vercel Function. Vercel serves the web pages itself, keeps no
 * files between requests and runs several copies at once, so everything that
 * has to last goes to a database server.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { Accounts } from './account/accounts.ts';
import { createMailer } from './account/mailer.ts';
import { DatabaseStore } from './booking/databaseStore.ts';
import { RemoteDatabase } from './database/remoteDatabase.ts';
import { appFrom, bookingModeFrom, tidyUp, wholeNumber } from './settings.ts';

const { env } = process;

async function start() {
  // The pretend bookings carry on after the answer, which a function cannot do for long enough.
  if (bookingModeFrom(env) !== 'links') throw new Error('Set BOOKING_MODE to links on Vercel.');
  const url = env.TURSO_DATABASE_URL?.trim();
  if (!url) throw new Error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. Without a database, trips would be lost between requests.');
  const db = new RemoteDatabase(url, env.TURSO_AUTH_TOKEN?.trim() || undefined);
  const [store, accounts] = await Promise.all([DatabaseStore.open(db), Accounts.open(db)]);
  const retentionDays = wholeNumber(env, 'RETENTION_DAYS') ?? 30;
  // Each new copy clears up once, because nothing runs here between requests.
  waitUntil(tidyUp(store, accounts, retentionDays || undefined));
  // Vercel is the one proxy in front, and it sets the visitor's address itself.
  return appFrom(env, { store, accounts, mailer: createMailer(env), trustProxy: 1, retentionDays: retentionDays || undefined, finishLater: waitUntil });
}

let app: ReturnType<typeof start> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    app ??= start();
    (await app)(req, res);
  } catch (error) {
    // The next request tries again, for example after the database was out of reach for a moment.
    app = undefined;
    console.error('The app could not start.', error);
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'The travel planner is not available right now. Try again in a minute.' } }));
  }
}
