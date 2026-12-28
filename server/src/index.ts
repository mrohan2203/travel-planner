import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Accounts } from './account/accounts.ts';
import { createMailer } from './account/mailer.ts';
import { DatabaseStore } from './booking/databaseStore.ts';
import { Store, type TripStore } from './booking/store.ts';
import { appFrom, bookingModeFrom, tidyUp, wholeNumber } from './settings.ts';

const root = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
if (existsSync(root('.env'))) process.loadEnvFile(root('.env'));
const { env } = process;

bookingModeFrom(env);
const retentionDays = wholeNumber(env, 'RETENTION_DAYS') || undefined;

/** One JSON file suits one person. A public server keeps its trips in a database. */
async function openStore(): Promise<TripStore> {
  const file = env.DATABASE_FILE?.trim();
  if (!file) return new Store(root('data/bookings.json'));
  // Loaded only when it is wanted, because Node still marks its SQLite as new and says so on every start.
  const { FileDatabase } = await import('./database/fileDatabase.ts');
  const store = await DatabaseStore.open(new FileDatabase(isAbsolute(file) ? file : root(file)));
  await store.settleInterrupted();
  return store;
}
const store = await openStore();

/** Accounts share the trips' database, or have their own file when the trips are in JSON. */
async function openAccounts(): Promise<Accounts | undefined> {
  const file = env.DATABASE_FILE?.trim() || 'data/accounts.db';
  let module: typeof import('./database/fileDatabase.ts');
  try {
    module = await import('./database/fileDatabase.ts');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    console.error('Signing in needs Node 22.13 or later, so it is switched off.');
    return undefined;
  }
  return Accounts.open(new module.FileDatabase(isAbsolute(file) ? file : root(file)));
}
const accounts = await openAccounts();

void tidyUp(store, accounts, retentionDays);
setInterval(() => void tidyUp(store, accounts, retentionDays), 3_600_000).unref();

const port = Number(env.PORT || 3001);
// Local only by default, so that nothing is public until someone decides so.
const host = env.HOST || '127.0.0.1';
const onlyThisComputer = ['127.0.0.1', 'localhost', '::1'].includes(host);

const app = appFrom(env, {
  store,
  accounts,
  mailer: createMailer(env, onlyThisComputer ? root('data/outbox') : undefined),
  trustProxy: wholeNumber(env, 'TRUST_PROXY'),
  retentionDays,
});

if (existsSync(root('dist/index.html'))) {
  // The build puts a hash in the name of every file in assets, so a changed file has a new name.
  app.use('/assets', express.static(root('dist/assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(root('dist')));
}

const server = app.listen(port, host, (error?: Error) => {
  if (error) throw error;
  console.log(`Travel planner API on http://${host}:${port}`);
});

// Lets requests that have started finish when the server is stopped, for example to put a new version up.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => { store.close?.(); accounts?.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
