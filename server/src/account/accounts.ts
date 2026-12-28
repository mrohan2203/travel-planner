/**
 * Accounts, and what is saved to them. It is always a database, because an
 * account needs lookups that a JSON file cannot do safely. The trips themselves
 * stay in the trip store: this only knows which account each one belongs to.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { lastDay, tripKey } from '../../../shared/trip.ts';
import type { Money, PriceWatch, SavedSearch, TripRequest } from '../../../shared/types.ts';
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
/** Each one costs several searches a day. */
export const MOST_WATCHES = 5;

/** A watch with what the daily check needs to know. */
export interface OpenWatch extends PriceWatch {
  user: Pick<User, 'id' | 'email' | 'confirmed'>;
  /** The price in the last email, or the first price. */
  told: Money;
}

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
  'CREATE TABLE IF NOT EXISTS watches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, same TEXT NOT NULL, checked INTEGER NOT NULL, first_day TEXT NOT NULL, request TEXT NOT NULL, first TEXT NOT NULL, now TEXT NOT NULL, told TEXT NOT NULL, UNIQUE (user_id, same))',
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
      ...['sessions', 'codes', 'searches', 'watches', 'user_trips'].map((table) => ({ sql: `DELETE FROM ${table} WHERE user_id = ?`, args: [userId] })),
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
    const same = sha256(tripKey(request));
    return this.db.batch([
      { sql: `INSERT INTO searches (id, user_id, same, searched, last_day, request, total) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, same) DO UPDATE SET searched = excluded.searched, request = excluded.request, total = excluded.total`,
      args: [randomUUID(), userId, same, this.now(), lastDay(request), JSON.stringify(request), JSON.stringify(total)] },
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

  async watches(userId: string): Promise<PriceWatch[]> {
    return (await this.db.all('SELECT * FROM watches WHERE user_id = ? ORDER BY first_day, rowid', userId)).map(toWatch);
  }

  /** Watching the same trip again changes nothing. False when the account watches as many as it may. */
  async watch(userId: string, request: TripRequest, price: Money): Promise<boolean> {
    const [same, text] = [sha256(tripKey(request)), JSON.stringify(price)];
    // Counted and added in one statement, so that two at once cannot go over the limit.
    const added = await this.db.run(`INSERT INTO watches (id, user_id, same, checked, first_day, request, first, now, told)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM watches WHERE user_id = ?) < ? ON CONFLICT (user_id, same) DO NOTHING`,
    randomUUID(), userId, same, this.now(), request.departDate, JSON.stringify(request), text, text, text, userId, MOST_WATCHES);
    return added > 0 || (await this.db.all('SELECT id FROM watches WHERE user_id = ? AND same = ?', userId, same)).length > 0;
  }

  async unwatch(userId: string, id: string): Promise<void> {
    await this.db.run('DELETE FROM watches WHERE user_id = ? AND id = ?', userId, id);
  }

  /** Watches that were last checked before a time, the longest ago first. With a user, only theirs. */
  async dueWatches(checkedBefore: number, most: number, userId?: string): Promise<OpenWatch[]> {
    const rows = await this.db.all(`SELECT watches.*, email, confirmed FROM watches JOIN users ON users.id = user_id
      WHERE checked < ? AND first_day >= ? AND (? = '' OR user_id = ?) ORDER BY checked LIMIT ?`,
    checkedBefore, new Date(this.now()).toISOString().slice(0, 10), userId ?? '', userId ?? '', most);
    return rows.map((r) => ({ ...toWatch(r), told: JSON.parse(r.told as string) as Money, user: { id: r.user_id as string, email: r.email as string, confirmed: r.confirmed === 1 } }));
  }

  /** Claims a watch for checking. False when another check has just taken it. */
  async takeWatch({ id, checkedAt }: PriceWatch): Promise<boolean> {
    return (await this.db.run('UPDATE watches SET checked = ? WHERE id = ? AND checked = ?', this.now(), id, Date.parse(checkedAt))) > 0;
  }

  async priceWatch(id: string, now: Money, told: Money): Promise<void> {
    await this.db.run('UPDATE watches SET now = ?, told = ? WHERE id = ?', JSON.stringify(now), JSON.stringify(told), id);
  }

  /** Clears out what has expired, and with a time also the searches for days before it. */
  tidy(endedBefore?: number): Promise<void> {
    return this.db.batch([
      { sql: 'DELETE FROM sessions WHERE expires <= ?', args: [this.now()] },
      { sql: 'DELETE FROM codes WHERE expires <= ?', args: [this.now()] },
      // A day is kept in hand, because it can still be yesterday where the trip starts.
      { sql: 'DELETE FROM watches WHERE first_day < ?', args: [new Date(this.now() - 24 * 60 * MINUTE).toISOString().slice(0, 10)] },
      ...(endedBefore === undefined ? [] : [{ sql: 'DELETE FROM searches WHERE last_day < ?', args: [new Date(endedBefore).toISOString().slice(0, 10)] }]),
    ]);
  }

  close(): void {
    this.db.close();
  }
}

const toWatch = (r: Row): PriceWatch => ({
  id: r.id as string, request: JSON.parse(r.request as string) as TripRequest, first: JSON.parse(r.first as string) as Money, now: JSON.parse(r.now as string) as Money,
  checkedAt: new Date(r.checked as number).toISOString(),
});

const toUser = ([row]: Row[]): User | undefined =>
  row && { id: row.id as string, email: row.email as string, confirmed: row.confirmed === 1, passwordHash: row.password as string };
