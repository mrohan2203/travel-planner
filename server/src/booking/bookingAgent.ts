/**
 * Books an itinerary one segment at a time in the order of travel, each
 * through its own provider.
 *
 * The outcome is all or nothing. If any segment fails, everything already booked is cancelled in reverse order.
 * The caller can then re-plan around the service that failed (see
 * servicesToAvoid) and book the new itinerary.
 */
import type { Awaitable } from '../database/database.ts';
import { randomUUID } from 'node:crypto';
import type { Booking, Itinerary, Mode, Segment, SegmentBooking, Traveler } from '../../../shared/types.ts';
import { withoutFlightLists } from '../planner/journeys.ts';
import { ProviderError, type Bookable, type BookingConfirmation, type Providers } from '../providers/types.ts';
import { convert, groupByCurrency, sum } from '../util/money.ts';

export interface AgentOptions {
  /** Total tries for one call when the provider is unavailable or times out. */
  maxAttempts: number;
  timeoutMs: number;
  retryDelayMs: number;
}

export const DEFAULT_AGENT_OPTIONS: AgentOptions = { maxAttempts: 3, timeoutMs: 15_000, retryDelayMs: 400 };

/** Statuses where the traveller holds, or may still hold, a paid booking. */
const HELD = new Set<SegmentBooking['status']>(['confirmed', 'cancelling', 'cancel_failed']);

export class BookingAgent {
  private readonly providers: Providers;
  private readonly options: AgentOptions;

  constructor(providers: Providers, options: Partial<AgentOptions> = {}) {
    this.providers = providers;
    this.options = { ...DEFAULT_AGENT_OPTIONS, ...options };
  }

  /** The starting record, with nothing booked. Pass it to run(). */
  open(planned: Itinerary, traveler: Traveler): Booking {
    const itinerary = withoutFlightLists(planned);
    const booking: Booking = {
      id: randomUUID(),
      itineraryId: itinerary.id,
      createdAt: new Date().toISOString(),
      status: 'in_progress',
      traveler,
      itinerary,
      segments: segmentsOf(itinerary).map((s) => ({
        segmentId: s.id,
        provider: s.provider,
        status: s.mode === 'walk' ? 'not_required' : 'pending',
        attempts: 0,
      })),
      totalFare: { amountMinor: 0, currency: itinerary.request.currency },
      chargedByCurrency: [],
    };
    return booking;
  }

  /** Books every segment. Calls onUpdate after each change, so progress can be saved and shown. */
  async run(booking: Booking, onUpdate: (booking: Booking) => Awaitable<void> = () => {}): Promise<Booking> {
    const update = async () => {
      this.total(booking);
      await onUpdate(booking);
    };
    const { traveler } = booking;
    if (!traveler) throw new Error('A booking needs a traveller.');
    const segments = segmentsOf(booking.itinerary);
    const queue = segments
      .map((segment) => ({ segment, record: booking.segments.find((r) => r.segmentId === segment.id)! }))
      .filter(({ record }) => record.status === 'pending');
    const booked: typeof queue = [];

    for (const item of queue) {
      const { segment, record } = item;
      record.status = 'booking';
      await update();
      try {
        const confirmation = await this.bookSegment(booking, traveler, segment, record);
        record.status = 'confirmed';
        record.confirmationId = confirmation.confirmationId;
        record.fare = confirmation.fare;
        booked.push(item);
        await update();
      } catch (error) {
        record.error = describe(error);
        booking.failure = { segmentId: segment.id, message: record.error.message };
        for (const other of queue) if (other.record.status === 'pending') other.record.status = 'skipped';

        // A timeout, or a fare above the quote, can leave a live booking behind.
        const mayBeLive = record.confirmationId !== undefined || record.error.code === 'TIMEOUT';
        record.status = mayBeLive ? 'cancelling' : 'failed';
        await update();
        if (mayBeLive) record.status = (await this.cancelSegment(booking, segment, record)) ? 'failed' : 'cancel_failed';

        for (const done of booked.reverse()) {
          done.record.status = 'cancelling';
          await update();
          const cancelled = await this.cancelSegment(booking, done.segment, done.record);
          done.record.status = cancelled ? 'cancelled' : 'cancel_failed';
          await update();
        }
        booking.status = booking.segments.some((r) => r.status === 'cancel_failed') ? 'needs_attention' : 'rolled_back';
        await update();
        return booking;
      }
    }
    booking.status = 'confirmed';
    await update();
    return booking;
  }

  private async bookSegment(booking: Booking, traveler: Traveler, segment: Segment, record: SegmentBooking): Promise<BookingConfirmation> {
    const provider = this.providerFor(segment.mode);
    const confirmation = await this.withRetries(
      () => provider.book({ offer: segment, traveler, idempotencyKey: keyFor(booking, segment) }),
      () => record.attempts++,
    );
    const { fare } = confirmation;
    if (fare.currency !== segment.fare.currency || fare.amountMinor > segment.fare.amountMinor) {
      record.confirmationId = confirmation.confirmationId;
      record.fare = fare;
      throw new ProviderError('REJECTED', `The fare for ${segment.serviceName} went up after it was quoted.`);
    }
    return confirmation;
  }

  private async cancelSegment(booking: Booking, segment: Segment, record: SegmentBooking): Promise<boolean> {
    const provider = this.providerFor(segment.mode);
    try {
      await this.withRetries(() =>
        provider.cancel({ confirmationId: record.confirmationId, idempotencyKey: keyFor(booking, segment) }),
      );
      return true;
    } catch (error) {
      const { code, message } = describe(error);
      record.error = { code, message: `Could not be cancelled: ${message}` };
      return false;
    }
  }

  private async withRetries<T>(call: () => Promise<T>, onAttempt: () => void = () => {}): Promise<T> {
    let uncertain = false;
    for (let attempt = 1; ; attempt++) {
      onAttempt();
      try {
        return await withTimeout(call(), this.options.timeoutMs);
      } catch (error) {
        const known = error instanceof ProviderError ? error : new ProviderError('UNAVAILABLE', messageOf(error));
        uncertain ||= known.code === 'TIMEOUT' || !(error instanceof ProviderError);
        if (known.retryable && attempt < this.options.maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs * 2 ** (attempt - 1)));
          continue;
        }
        // If any attempt may have gone through, say so, whatever the last one returned.
        throw uncertain ? new ProviderError('TIMEOUT', known.message) : known;
      }
    }
  }

  private total(booking: Booking): void {
    const { currency } = booking.itinerary.request;
    const held = booking.segments.filter((r) => r.fare && HELD.has(r.status));
    for (const record of booking.segments) {
      if (record.fare) record.fareInDisplayCurrency = convert(record.fare, currency, booking.itinerary.rates);
    }
    booking.totalFare = sum(held.map((r) => r.fareInDisplayCurrency!), currency);
    booking.chargedByCurrency = groupByCurrency(held.map((r) => r.fare!));
  }

  private providerFor(mode: Mode): Bookable {
    if (mode === 'walk') throw new Error('Walking segments are not booked.');
    return this.providers[mode];
  }
}

export const segmentsOf = (itinerary: Itinerary): Segment[] => itinerary.journeys.flatMap((j) => j.segments);

/** What a re-plan should leave out: the service that failed, plus any avoided before it. */
export function servicesToAvoid(booking: Booking): string[] {
  const failed = segmentsOf(booking.itinerary).find((s) => s.id === booking.failure?.segmentId);
  return [...new Set([...booking.itinerary.avoidedServices, ...(failed ? [failed.serviceKey] : [])])];
}

/** One key per segment of one booking, so a retry can never book twice. */
export const keyFor = (booking: Booking, segment: Pick<Segment, 'id'>) => `${booking.id}:${segment.id}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function describe(error: unknown): { code: string; message: string } {
  return { code: error instanceof ProviderError ? error.code : 'UNKNOWN', message: messageOf(error) };
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderError('TIMEOUT', 'The provider did not answer in time.')), timeoutMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
