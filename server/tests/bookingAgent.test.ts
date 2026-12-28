import { beforeEach, describe, expect, it } from 'vitest';
import type { Booking, Itinerary, Mode } from '../../shared/types.ts';
import { BookingAgent, segmentsOf, servicesToAvoid } from '../src/booking/bookingAgent.ts';
import { createProviders } from '../src/providers/registry.ts';
import {
  ProviderError, type BookingConfirmation, type BookingRequest, type CancelRequest, type Providers,
} from '../src/providers/types.ts';
import { convert } from '../src/util/money.ts';
import { makePlanner, trip } from './helpers.ts';

const traveler = { name: 'Test Traveller', email: 'test@example.com' };
const BOOKABLE = ['cab', 'transit', 'train', 'flight'] as const;

let providers: Providers;
let itinerary: Itinerary;
let log: string[];
let live: Map<string, string>;
let onBook: (mode: Mode, request: BookingRequest) => Promise<BookingConfirmation> | undefined;
let onCancel: (mode: Mode, request: CancelRequest) => Promise<void> | undefined;

/** Real search, scripted booking. `live` is what the providers believe is booked. */
beforeEach(async () => {
  providers = createProviders({});
  log = [];
  live = new Map();
  onBook = () => undefined;
  onCancel = () => undefined;
  for (const mode of BOOKABLE) {
    providers[mode].book = async (request) => {
      log.push(`book ${mode}`);
      const scripted = await onBook(mode, request);
      const confirmation = scripted ?? { confirmationId: `${mode}-${live.size + 1}`, fare: request.offer.fare };
      live.set(request.idempotencyKey, mode);
      return confirmation;
    };
    providers[mode].cancel = async (request) => {
      log.push(`cancel ${mode}`);
      await onCancel(mode, request);
      live.delete(request.idempotencyKey);
    };
  }
  // Night arrival in London, so the outbound uses transit, a flight and a cab.
  itinerary = await makePlanner(providers).plan(trip('newYork', 'london'));
  const modes = ['transit', 'flight', 'cab'] as const;
  itinerary.journeys[0]!.segments.forEach((s, i) => { s.mode = modes[i]!; });
});

const agent = () => new BookingAgent(providers, { retryDelayMs: 1, timeoutMs: 40 });
const book = (onUpdate?: (b: Booking) => void) => agent().run(agent().open(itinerary, traveler), onUpdate);
const statusOf = (booking: Booking) =>
  Object.fromEntries(segmentsOf(itinerary).map((s) => [s.mode, booking.segments.find((r) => r.segmentId === s.id)!.status]));
const recordOf = (booking: Booking, mode: Mode) =>
  booking.segments.find((r) => r.segmentId === segmentsOf(itinerary).find((s) => s.mode === mode)!.id)!;

describe('when every segment books', () => {
  it('books each through its own provider, in the order of travel', async () => {
    const booking = await book();
    expect(booking.status).toBe('confirmed');
    expect(log).toEqual(['book transit', 'book flight', 'book cab']);
    expect(new Set(booking.segments.map((r) => r.confirmationId)).size).toBe(3);
  });

  it('totals fares across currencies', async () => {
    const booking = await book();
    const expected = segmentsOf(itinerary).reduce((n, s) => n + convert(s.fare, 'USD', itinerary.rates).amountMinor, 0);
    expect(booking.totalFare).toEqual({ amountMinor: expected, currency: 'USD' });
    expect(booking.totalFare).toEqual(itinerary.totalFare);
    expect(booking.chargedByCurrency.map((m) => m.currency).sort()).toEqual(['GBP', 'USD']);
  });

  it('reports progress as it goes', async () => {
    const seen: string[] = [];
    await book((b) => seen.push(statusOf(b).transit!));
    expect(seen.slice(0, 2)).toEqual(['booking', 'confirmed']);
  });

  it('does not try to book a walk', async () => {
    segmentsOf(itinerary)[0]!.mode = 'walk';
    const booking = await book();
    expect(statusOf(booking).walk).toBe('not_required');
    expect(booking.status).toBe('confirmed');
    expect(log).toEqual(['book flight', 'book cab']);
  });
});

describe('when one segment fails', () => {
  const failOn = (mode: Mode, error = new ProviderError('SOLD_OUT', 'Sold out.')) => {
    onBook = (m) => (m === mode ? Promise.reject(error) : undefined);
  };

  it('cancels what was already booked, newest first, and owes nothing', async () => {
    failOn('cab');
    const booking = await book();
    expect(booking.status).toBe('rolled_back');
    expect(log).toEqual(['book transit', 'book flight', 'book cab', 'cancel flight', 'cancel transit']);
    expect(statusOf(booking)).toEqual({ flight: 'cancelled', transit: 'cancelled', cab: 'failed' });
    expect(live.size).toBe(0);
    expect(booking.totalFare.amountMinor).toBe(0);
  });

  it('names the failed segment and the reason', async () => {
    failOn('cab');
    const booking = await book();
    expect(booking.failure).toEqual({ segmentId: recordOf(booking, 'cab').segmentId, message: 'Sold out.' });
    expect(recordOf(booking, 'cab').error).toEqual({ code: 'SOLD_OUT', message: 'Sold out.' });
  });

  it('skips the segments it had not reached', async () => {
    failOn('flight');
    const booking = await book();
    expect(log).toEqual(['book transit', 'book flight', 'cancel transit']);
    expect(statusOf(booking)).toEqual({ transit: 'cancelled', flight: 'failed', cab: 'skipped' });
  });

  it('re-plans around the failed service, and the new itinerary books', async () => {
    failOn('flight');
    const failed = await book();
    const avoid = servicesToAvoid(failed);
    expect(avoid).toEqual([segmentsOf(itinerary)[1]!.serviceKey]);

    onBook = () => undefined;
    itinerary = await makePlanner(providers).plan(itinerary.request, avoid);
    expect(segmentsOf(itinerary).map((s) => s.serviceKey)).not.toContain(avoid[0]);
    expect((await book()).status).toBe('confirmed');
  });

  it('flags the booking when a cancellation fails, and still counts that fare', async () => {
    failOn('cab');
    onCancel = (mode) => (mode === 'flight' ? Promise.reject(new ProviderError('REJECTED', 'Not refundable.')) : undefined);
    const booking = await book();
    expect(booking.status).toBe('needs_attention');
    expect(statusOf(booking)).toEqual({ flight: 'cancel_failed', transit: 'cancelled', cab: 'failed' });
    expect(recordOf(booking, 'flight').confirmationId).toBeDefined();
    expect(booking.totalFare).toEqual(convert(segmentsOf(itinerary)[1]!.fare, 'USD', itinerary.rates));
  });

  it('refuses a fare above the quote and cancels that segment too', async () => {
    onBook = async (mode, { offer }) =>
      mode === 'cab'
        ? { confirmationId: 'cab-dear', fare: { ...offer.fare, amountMinor: offer.fare.amountMinor + 1 } }
        : { confirmationId: mode, fare: offer.fare };
    const booking = await book();
    expect(booking.status).toBe('rolled_back');
    expect(log.slice(3)).toEqual(['cancel cab', 'cancel flight', 'cancel transit']);
    expect(live.size).toBe(0);
  });
});

describe('unreliable providers', () => {
  it('retries an outage with the same idempotency key', async () => {
    const keys: string[] = [];
    onBook = (mode, request) => {
      if (mode !== 'flight') return undefined;
      keys.push(request.idempotencyKey);
      return keys.length < 3 ? Promise.reject(new ProviderError('UNAVAILABLE', 'Down.')) : undefined;
    };
    const booking = await book();
    expect(booking.status).toBe('confirmed');
    expect(recordOf(booking, 'flight').attempts).toBe(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('does not retry a definite no', async () => {
    onBook = (mode) => (mode === 'flight' ? Promise.reject(new ProviderError('SOLD_OUT', 'Sold out.')) : undefined);
    expect(recordOf(await book(), 'flight').attempts).toBe(1);
  });

  it('cancels a booking that timed out, because it may have gone through', async () => {
    onBook = (mode, { idempotencyKey }) => {
      if (mode !== 'cab') return undefined;
      live.set(idempotencyKey, mode);
      return new Promise(() => {});
    };
    const booking = await book();
    expect(booking.status).toBe('rolled_back');
    expect(log).toContain('cancel cab');
    expect(live.size).toBe(0);
  });
});
