import type { Booking, Itinerary } from '../../../shared/types.ts';
import type { Database, Row } from '../database/database.ts';
import { tripEnd, type TripStore } from './store.ts';

const TABLES = [
  'CREATE TABLE IF NOT EXISTS itineraries (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, json TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS itineraries_expire ON itineraries (expires)',
  'CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, itinerary_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, ends INTEGER NOT NULL, json TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS bookings_end ON bookings (ends)',
];

/**
 * Keeps trips in a database. Unlike the JSON file it writes one trip at a
 * time, keeps plans through a restart, and can be shared by several servers.
 */
export class DatabaseStore implements TripStore {
  private readonly db: Database;

  private constructor(db: Database) {
    this.db = db;
  }

  static async open(db: Database): Promise<DatabaseStore> {
    await db.batch(TABLES.map((sql) => ({ sql })));
    return new DatabaseStore(db);
  }

  /** Call once when the only process starts: a booking that was running when it stopped has an unknown outcome. */
  async settleInterrupted(): Promise<void> {
    for (const { json } of await this.db.all("SELECT json FROM bookings WHERE status = 'in_progress'")) {
      await this.saveBooking({ ...(JSON.parse(json as string) as Booking), status: 'needs_attention' });
    }
  }

  async saveItinerary(itinerary: Itinerary): Promise<void> {
    await this.db.batch([
      { sql: 'DELETE FROM itineraries WHERE expires < ?', args: [Date.now()] },
      { sql: 'INSERT INTO itineraries (id, expires, json) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET expires = excluded.expires, json = excluded.json',
        args: [itinerary.id, Date.parse(itinerary.expiresAt), JSON.stringify(itinerary)] },
    ]);
  }

  async itinerary(id: string): Promise<Itinerary | undefined> {
    return read<Itinerary>(await this.db.all('SELECT json FROM itineraries WHERE id = ? AND expires >= ?', id, Date.now()));
  }

  async saveBooking(booking: Booking): Promise<void> {
    await this.db.run(`INSERT INTO bookings (id, itinerary_id, status, ends, json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET status = excluded.status, ends = excluded.ends, json = excluded.json`,
    booking.id, booking.itineraryId, booking.status, tripEnd(booking), JSON.stringify(booking));
  }

  async booking(id: string): Promise<Booking | undefined> {
    return read<Booking>(await this.db.all('SELECT json FROM bookings WHERE id = ?', id));
  }

  async bookingFor(itineraryId: string): Promise<Booking | undefined> {
    return read<Booking>(await this.db.all('SELECT json FROM bookings WHERE itinerary_id = ?', itineraryId));
  }

  async deleteBooking(id: string): Promise<boolean> {
    const found = await this.booking(id);
    if (!found) return false;
    await this.db.batch([
      { sql: 'DELETE FROM itineraries WHERE id = ?', args: [found.itineraryId] },
      { sql: 'DELETE FROM bookings WHERE id = ?', args: [id] },
    ]);
    return true;
  }

  deleteEndedBefore(time: number): Promise<number> {
    return this.db.run('DELETE FROM bookings WHERE ends < ?', time);
  }

  close(): void {
    this.db.close();
  }
}

const read = <T>([row]: Row[]): T | undefined => (row ? (JSON.parse(row.json as string) as T) : undefined);
