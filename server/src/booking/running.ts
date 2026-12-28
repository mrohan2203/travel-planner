/** Keeps how each flight and train of a booked trip is running, from the traveller or a live source. */
import { delayKey } from '../../../shared/tripDay.ts';
import type { Booking } from '../../../shared/types.ts';
import type { FlightStatusSource } from '../providers/live/flightStatus.ts';
import { MINUTE, ms } from '../util/time.ts';
import { segmentsOf } from './bookingAgent.ts';

/** Status is worth asking for from a day before departure until a while after landing. */
const BEFORE_MS = 24 * 60 * MINUTE;
const AFTER_MS = 3 * 60 * MINUTE;
/** The free plan has few lookups, so each flight is asked for at most this often. */
const ASK_EVERY_MS = 10 * MINUTE;

/** Records a delay the traveller entered. Null takes it away. Returns false for a leg the trip does not have. */
export function enterDelay(booking: Booking, segmentId: string, leg: number, minutes: number | null, cancelled = false): boolean {
  const segment = segmentsOf(booking.itinerary).find((s) => s.id === segmentId);
  if (!segment || (segment.mode !== 'flight' && segment.mode !== 'train') || leg < 0 || leg >= (segment.flights?.length ?? 1)) return false;
  const { [delayKey(segmentId, leg)]: _old, ...running } = booking.running ?? {};
  if (minutes !== null || cancelled) {
    const late = minutes ?? 0;
    running[delayKey(segmentId, leg)] = { departLate: late, arriveLate: late, source: 'entered', checkedAt: new Date().toISOString(), ...(cancelled ? { cancelled } : {}) };
  }
  booking.running = running;
  return true;
}

export class StatusChecker {
  private readonly source: FlightStatusSource;
  private readonly asked = new Map<string, number>();

  constructor(source: FlightStatusSource) {
    this.source = source;
  }

  /** Asks about the flights that are close enough to matter. Returns the changes, because the booking may move on meanwhile. */
  async check(booking: Booking, now = Date.now()): Promise<NonNullable<Booking['running']>> {
    const found: NonNullable<Booking['running']> = {};
    await Promise.all(segmentsOf(booking.itinerary).flatMap((s) => (s.flights ?? []).map(async (leg, n) => {
      const key = delayKey(s.id, n);
      const near = now > ms(s.departAt) - BEFORE_MS && now < ms(s.arriveAt) + AFTER_MS;
      if (!near || !leg.number || now - (this.asked.get(key) ?? 0) < ASK_EVERY_MS) return;
      this.asked.set(key, now);
      try {
        const status = await this.source.check(leg);
        if (status) found[key] = status;
      } catch (error) {
        console.error(`Flight status could not be loaded. ${(error as Error).message}`);
      }
    })));
    return found;
  }
}
