/**
 * Accounts, and what is saved to them. It is always a database, because an
 * account needs lookups that a JSON file cannot do safely. The trips themselves
 * stay in the trip store: this only knows which account each one belongs to.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Money, SavedSearch, TripRequest } from '../../../shared/types.ts';
import type { Database, Row } from '../database/database.ts';

export interface User {
  id: string;
  email: string;
  confirmed: boolean;
  passwordHash: string;
}

/** confirm: the address belongs to the person who signed up. reset: choose a new password. */
export type CodePurpose = 'confirm' | 'reset';

const MINUTE = 60_000;
export const SESSION_MS = 30 * 24 * 60 * MINUTE;
export const CODE_MINUTES = 15;
/** Wrong tries before a code stops working. */
const CODE_TRIES = 5;
export const MOST_SEARCHES = 100;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** One person can type their address in capitals on one day and not on the next. */
export const tidyEmail = (email: string) => email.trim().toLowerCase();

const TABLES = [
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  'CREATE TABLE IF NOT EXISTS codes (user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, purpose TEXT NOT NULL, code TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, purpose))',
  'CREATE TABLE IF NOT EXISTS user_trips (booking_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS user_trips_user ON user_trips (user_id)',
  'CREATE TABLE IF NOT EXISTS searches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, same TEXT NOT NULL, searched INTEGER NOT NULL, last_day TEXT NOT NULL, request TEXT NOT NULL, total TEXT NOT NULL, UNIQUE (user_id, same))',
];

export class Accounts {
  private readonly db: Database;
  private readonly now: () => number;

  private constructor(db: Database, now: () => number) {
    this.db = db;
    this.now = now;
  }

  static async open(db: Database, now: () => number = Date.now): Promise<Accounts> {
    await db.batch(TABLES.map((sql) => ({ sql })));
    return new Accounts(db, now);
  }

  /** Undefined when the address already has an account. */
  async create(email: string, passwordHash: string): Promise<User | undefined> {
    const id = randomUUID();
    const added = await this.db.run('INSERT INTO users (id, email, password, created) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO NOTHING', id, tidyEmail(email), passwordHash, this.now());
    return added ? toUser(await this.db.all('SELECT * FROM users WHERE id = ?', id)) : undefined;
  }

  async byEmail(email: string): Promise<User | undefined> {
    return toUser(await this.db.all('SELECT * FROM users WHERE email = ?', tidyEmail(email)));
  }

  /** Deletes the account with its sessions, searches and codes. Returns its trips, which are kept elsewhere. */
  async delete(userId: string): Promise<string[]> {
    const trips = await this.tripIds(userId);
    // Each table is named, because not every database server follows the references by itself.
    await this.db.batch([
      ...['sessions', 'codes', 'searches', 'user_trips'].map((table) => ({ sql: `DELETE FROM ${table} WHERE user_id = ?`, args: [userId] })),
      { sql: 'DELETE FROM users WHERE id = ?', args: [userId] },
    ]);
    return trips;
  }

  /** A token for the visitor's cookie. Only its hash is kept, so a copy of the database signs nobody in. */
  async startSession(userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.run('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)', sha256(token), userId, this.now() + SESSION_MS);
    return token;
  }

  async bySession(token: string): Promise<User | undefined> {
    return toUser(await this.db.all('SELECT users.* FROM sessions JOIN users ON users.id = user_id WHERE token = ? AND expires > ?', sha256(token), this.now()));
  }

  async endSession(token: string): Promise<void> {
    await this.db.run('DELETE FROM sessions WHERE token = ?', sha256(token));
  }

  /** Eight digits to type in. A new one replaces the last. */
  async makeCode(userId: string, purpose: CodePurpose): Promise<string> {
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    await this.db.run('INSERT OR REPLACE INTO codes (user_id, purpose, code, expires) VALUES (?, ?, ?, ?)', userId, purpose, sha256(userId + code), this.now() + CODE_MINUTES * MINUTE);
    return code;
  }

  /** True once for the right code. */
  async useCode(userId: string, purpose: CodePurpose, code: string): Promise<boolean> {
    // The try is counted before the code is compared, so that many at once cannot slip past the limit.
    const [row] = await this.db.all('UPDATE codes SET tries = tries + 1 WHERE user_id = ? AND purpose = ? AND expires > ? AND tries < ? RETURNING code', userId, purpose, this.now(), CODE_TRIES);
    if (row?.code !== sha256(userId + code)) return false;
    // Only one of two requests at the same moment gets to delete it.
    return (await this.db.run('DELETE FROM codes WHERE user_id = ? AND purpose = ? AND code = ?', userId, purpose, row.code as string)) > 0;
  }

  async confirm(userId: string): Promise<void> {
    await this.db.run('UPDATE users SET confirmed = 1 WHERE id = ?', userId);
  }

  /** Signs every device out too, in case someone else knew the old password. */
  setPassword(userId: string, passwordHash: string): Promise<void> {
    return this.db.batch([
      { sql: 'UPDATE users SET password = ? WHERE id = ?', args: [passwordHash, userId] },
      { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [userId] },
    ]);
  }

  async ownerOf(bookingId: string): Promise<string | undefined> {
    const [row] = await this.db.all('SELECT user_id FROM user_trips WHERE booking_id = ?', bookingId);
    return row?.user_id as string | undefined;
  }

  /** False when the trip already belongs to an account. */
  async addTrip(userId: string, bookingId: string): Promise<boolean> {
    return (await this.db.run('INSERT INTO user_trips (booking_id, user_id) VALUES (?, ?) ON CONFLICT (booking_id) DO NOTHING', bookingId, userId)) > 0;
  }

  async removeTrip(bookingId: string): Promise<void> {
    await this.db.run('DELETE FROM user_trips WHERE booking_id = ?', bookingId);
  }

  async tripIds(userId: string): Promise<string[]> {
    return (await this.db.all('SELECT booking_id FROM user_trips WHERE user_id = ?', userId)).map((r) => r.booking_id as string);
  }

  /** Searching for the same trip again moves it to the top with its new price. */
  saveSearch(userId: string, request: TripRequest, total: Money): Promise<void> {
    const { origin: a, destination: b, tripType, departDate, returnDate, earliestTime, arriveBy, travellers, bags, currency } = request;
    const same = sha256(JSON.stringify([a.lat, a.lon, a.city, b.lat, b.lon, b.city, tripType, departDate, returnDate, earliestTime, arriveBy, travellers, bags, currency]));
    return this.db.batch([
      { sql: `INSERT INTO searches (id, user_id, same, searched, last_day, request, total) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, same) DO UPDATE SET searched = excluded.searched, request = excluded.request, total = excluded.total`,
      args: [randomUUID(), userId, same, this.now(), returnDate ?? departDate, JSON.stringify(request), JSON.stringify(total)] },
      { sql: 'DELETE FROM searches WHERE user_id = ? AND id NOT IN (SELECT id FROM searches WHERE user_id = ? ORDER BY searched DESC, rowid DESC LIMIT ?)', args: [userId, userId, MOST_SEARCHES] },
    ]);
  }

  async searches(userId: string): Promise<SavedSearch[]> {
    return (await this.db.all('SELECT * FROM searches WHERE user_id = ? ORDER BY searched DESC, rowid DESC', userId)).map((r) => ({
      id: r.id as string, request: JSON.parse(r.request as string) as TripRequest, total: JSON.parse(r.total as string) as Money, searchedAt: new Date(r.searched as number).toISOString(),
    }));
  }

  /** One search, or all of them. */
  async deleteSearches(userId: string, id?: string): Promise<void> {
    if (id === undefined) await this.db.run('DELETE FROM searches WHERE user_id = ?', userId);
    else await this.db.run('DELETE FROM searches WHERE user_id = ? AND id = ?', userId, id);
  }

  /** Clears out what has expired, and with a time also the searches for days before it. */
  tidy(endedBefore?: number): Promise<void> {
    return this.db.batch([
      { sql: 'DELETE FROM sessions WHERE expires <= ?', args: [this.now()] },
      { sql: 'DELETE FROM codes WHERE expires <= ?', args: [this.now()] },
      ...(endedBefore === undefined ? [] : [{ sql: 'DELETE FROM searches WHERE last_day < ?', args: [new Date(endedBefore).toISOString().slice(0, 10)] }]),
    ]);
  }

  close(): void {
    this.db.close();
  }
}

const toUser = ([row]: Row[]): User | undefined =>
  row && { id: row.id as string, email: row.email as string, confirmed: row.confirmed === 1, passwordHash: row.password as string };
