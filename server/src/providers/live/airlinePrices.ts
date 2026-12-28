/**
 * What the airline itself charges for a flight found elsewhere. Airlines have no
 * open price service, so SerpApiAirlinePrices reads the airline's entry in the "booking options"
 * of Google Flights, through SerpApi: https://serpapi.com/google-flights-booking-options
 * One flight uses one search. SerpApi answers a repeat within the hour for free.
 */
import { z } from 'zod';
import { ONE_ADULT } from '../../../../shared/party.ts';
import type { Offer, SellerPrice, Travellers } from '../../../../shared/types.ts';
import { money } from '../../util/money.ts';
import { iso } from '../../util/time.ts';
import { NOT_OFFERED } from './googleFlights.ts';
import { askSerpApi, passengers, TRAVEL_CLASS } from './serpApi.ts';

export type AirlinePrice = Pick<SellerPrice, 'site' | 'fare' | 'quote' | 'includes'>;

export interface AirlinePriceSource {
  /** Undefined when the airline lists no price for exactly this trip. Throws when it could not be checked. */
  check(offer: Offer, travellers?: Travellers, options?: { fresh?: boolean }): Promise<AirlinePrice | undefined>;
}

/** Asks each source in turn until one has a price. Throws only when none has one and at least one could not be asked. */
export class FirstAirlinePrice implements AirlinePriceSource {
  private readonly sources: AirlinePriceSource[];
  constructor(sources: AirlinePriceSource[]) {
    this.sources = sources;
  }

  async check(...asked: Parameters<AirlinePriceSource['check']>): Promise<AirlinePrice | undefined> {
    let failure: unknown;
    for (const source of this.sources) {
      const price = await source.check(...asked).catch((error: unknown) => { failure = error; return undefined; });
      if (price) return price;
    }
    if (failure) throw failure;
    return undefined;
  }
}

const ticket = z.object({
  book_with: z.string(), airline: z.literal(true), price: z.number().positive(), option_title: z.string().optional(), baggage_prices: z.array(z.string()).optional(),
});
interface Answer { error?: string; booking_options?: { together?: unknown }[] }

export class SerpApiAirlinePrices implements AirlinePriceSource {
  private readonly key: string;
  constructor(key: string) {
    this.key = key;
  }

  async check({ flights = [], fare, cabin = 'economy' }: Offer, travellers = ONE_ADULT, { fresh = false } = {}): Promise<AirlinePrice | undefined> {
    if (!flights.length || flights.some((leg) => !leg.number)) throw new Error('A flight number is missing.');
    // The same currency as the other price, so that no exchange rate comes between them.
    const currency = NOT_OFFERED.has(fare.currency) ? 'USD' : fare.currency;
    const outbound = flights.map((leg) => ({
      flight_number: leg.number!.replace(' ', ''), departure_id: leg.from.code, arrival_id: leg.to.code, date: leg.departLocal.slice(0, 10),
    }));
    const answer = await askSerpApi<Answer>(new URLSearchParams({
      engine: 'google_flights', type: '2', ...passengers(travellers), travel_class: TRAVEL_CLASS[cabin], hl: 'en', currency, selected_flights_json: JSON.stringify({ outbound }), ...(fresh ? { no_cache: 'true' } : {}),
    }), this.key);

    const names = [...new Set(flights.map((leg) => leg.airline))];
    const sold = (answer.booking_options ?? []).flatMap(({ together }) => {
      const found = ticket.safeParse(together);
      const site = found.success ? names.find((name) => sameAirline(name, found.data.book_with)) : undefined;
      return found.success && site ? [{ ...found.data, site }] : [];
    });
    if (!sold.length) return undefined;
    const best = sold.reduce((low, t) => (t.price < low.price ? t : low));
    return {
      site: best.site, fare: money(best.price, currency),
      quote: { kind: 'live', note: `${best.site}'s own price, listed on Google Flights at ${iso(Date.now()).slice(11, 16)} UTC.` },
      includes: [best.option_title, ...(best.baggage_prices ?? [])].filter(Boolean).join(', ') || undefined,
    };
  }
}

/** "JetBlue" and "JetBlue Airways" are the same airline. */
export const sameAirline = (a: string, b: string) => {
  const [x, y] = [a, b].map((name) => name.toLowerCase().replace(/\b(airlines?|airways|air lines)\b/g, '').trim()) as [string, string];
  return x === y;
};
