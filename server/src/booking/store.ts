import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Booking, Itinerary } from '../../../shared/types.ts';
import type { Awaitable } from '../database/database.ts';

/** Where trips are kept. */
export interface TripStore {
  saveItinerary(itinerary: Itinerary): Awaitable<void>;
  /** Undefined once it has expired. */
  itinerary(id: string): Awaitable<Itinerary | undefined>;
  saveBooking(booking: Booking): Awaitable<void>;
  booking(id: string): Awaitable<Booking | undefined>;
  bookingFor(itineraryId: string): Awaitable<Booking | undefined>;
  /** False when there is no such booking. */
  deleteBooking(id: string): Awaitable<boolean>;
  /** Deletes the trips that were over by then, and says how many. */
  deleteEndedBefore(time: number): Awaitable<number>;
  close?(): void;
}

/** When the traveller gets to the end of the last journey. */
export const tripEnd = (booking: Booking): number => Date.parse(booking.itinerary.journeys.at(-1)!.arriveAt);

/**
 * Itineraries live in memory, because they expire after 30 minutes. Bookings
 * are also written to a JSON file so confirmation IDs survive a restart. That
 * suits one person on one computer. databaseStore.ts is for a public server.
 */
export class Store implements TripStore {
  private readonly itineraries = new Map<string, Itinerary>();
  private readonly bookings = new Map<string, Booking>();
  private readonly file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    let saved: Booking[] = [];
    try {
      saved = JSON.parse(readFileSync(file, 'utf8')) as Booking[];
    } catch (error) {
      if (error instanceof SyntaxError) {
        // One damaged file must not keep the whole app from starting. The copy keeps whatever can still be read by hand.
        const copy = `${file}.damaged-${Date.now()}`;
        copyFileSync(file, copy);
        console.error(`The saved bookings could not be read, so the app starts without them. The file was copied to ${copy}.`);
      } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    for (const booking of saved) {
      // The server stopped mid-booking, so what the providers hold is unknown.
      if (booking.status === 'in_progress') booking.status = 'needs_attention';
      // Bookings saved by the first version do not say where a price came from.
      for (const segment of booking.itinerary.journeys.flatMap((j) => j.segments)) {
        segment.quote ??= { kind: 'estimate', note: 'Sample fare from an earlier version.' };
      }
      this.bookings.set(booking.id, booking);
    }
  }

  saveItinerary(itinerary: Itinerary): void {
    for (const [id, old] of this.itineraries) if (Date.parse(old.expiresAt) < Date.now()) this.itineraries.delete(id);
    this.itineraries.set(itinerary.id, itinerary);
  }

  itinerary(id: string): Itinerary | undefined {
    const found = this.itineraries.get(id);
    return found && Date.parse(found.expiresAt) >= Date.now() ? found : undefined;
  }

  saveBooking(booking: Booking): void {
    this.bookings.set(booking.id, booking);
    this.write();
  }

  deleteBooking(id: string): boolean {
    const found = this.bookings.get(id);
    if (!found) return false;
    this.bookings.delete(id);
    this.itineraries.delete(found.itineraryId);
    this.write();
    return true;
  }

  deleteEndedBefore(time: number): number {
    const over = [...this.bookings.values()].filter((b) => tripEnd(b) < time);
    for (const { id } of over) this.bookings.delete(id);
    if (over.length) this.write();
    return over.length;
  }

  private write(): void {
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.bookings.values()], null, 1));
    renameSync(`${this.file}.tmp`, this.file);
  }

  booking(id: string): Booking | undefined {
    return this.bookings.get(id);
  }

  bookingFor(itineraryId: string): Booking | undefined {
    return [...this.bookings.values()].find((b) => b.itineraryId === itineraryId);
  }
}
