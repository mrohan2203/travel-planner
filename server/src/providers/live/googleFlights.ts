/**
 * Live flights and fares from Google Flights, through SerpApi (serpapi.com).
 * It searches only: neither service sells tickets, so booking stays simulated.
 */
import type { FlightLeg, Offer } from '../../../../shared/types.ts';
import { ONE_ADULT } from '../../../../shared/party.ts';
import { currencyOf } from '../../data/countries.ts';
import { airportByCode } from '../../data/world.ts';
import { money } from '../../util/money.ts';
import { iso, minutesBetween } from '../../util/time.ts';
import type { MockOptions } from '../mock/support.ts';
import type { FlightProvider } from '../types.ts';
import { flownKm, LiveFlightProvider, localToUtc, recordedFacts, type FlightQuery } from './liveFlights.ts';
import { askSerpApi, passengers, TRAVEL_CLASS } from './serpApi.ts';

interface Stop {
  id: string;
  name: string;
  /** Local time, "2027-02-10 18:25". */
  time: string;
}

interface Itinerary {
  flights: { departure_airport: Stop; arrival_airport: Stop; duration: number; airline: string; flight_number: string; airplane?: string; travel_class?: string }[];
  layovers?: { name: string; duration: number }[];
  price?: number;
}

interface Answer {
  error?: string;
  search_metadata?: { google_flights_url?: string };
  best_flights?: Itinerary[];
  other_flights?: Itinerary[];
}

/** Currencies the app quotes in that Google Flights does not offer. */
export const NOT_OFFERED = new Set(['KES', 'NGN']);

export class GoogleFlightsProvider extends LiveFlightProvider<Answer> {
  readonly name = 'Google Flights';
  private readonly key: string;

  /** `fallback` answers, with its own label, when the live source cannot. */
  constructor(key: string, fallback: FlightProvider, options: MockOptions = {}) {
    super(fallback, options);
    this.key = key;
  }

  protected async searchDate({ pairs, travellers = ONE_ADULT, cabin = 'economy', fresh }: FlightQuery, date: string): Promise<Offer[]> {
    const origin = pairs[0]!.from;
    const codes = (places: { code?: string }[]) => [...new Set(places.map((p) => p.code!))].sort().join(',');
    const local = currencyOf(origin.countryCode);
    const currency = NOT_OFFERED.has(local) ? 'USD' : local;
    const params = new URLSearchParams({
      engine: 'google_flights', type: '2', ...passengers(travellers), travel_class: TRAVEL_CLASS[cabin], hl: 'en', currency,
      departure_id: codes(pairs.map((p) => p.from)),
      arrival_id: codes(pairs.map((p) => p.to)),
      outbound_date: date,
    });
    const answer = await this.remember(params.toString(), () => askSerpApi<Answer>(params, this.key), fresh);
    const link = answer.search_metadata?.google_flights_url;
    return [...(answer.best_flights ?? []), ...(answer.other_flights ?? [])]
      .map((found) => this.toOffer(found, pairs, currency, link))
      .filter((offer): offer is Offer => offer !== undefined)
      .map((offer) => (cabin === 'economy' ? offer : { ...offer, cabin }));
  }

  private toOffer(found: Itinerary, pairs: FlightQuery['pairs'], currency: string, link?: string): Offer | undefined {
    const [first, last] = [found.flights[0], found.flights.at(-1)];
    if (!first || !last || !found.price) return undefined;
    const pair = pairs.find((p) => p.from.code === first.departure_airport.id && p.to.code === last.arrival_airport.id);
    if (!pair) return undefined;

    const departAt = localToUtc(first.departure_airport.time, pair.from.timeZone);
    const arriveAt = localToUtc(last.arrival_airport.time, pair.to.timeZone);
    if (!(minutesBetween(departAt, arriveAt) > 0)) return undefined;
    const numbers = found.flights.map((f) => f.flight_number);
    const serviceKey = `flight:${numbers.join('+')}@${departAt}`;
    const flights = found.flights.map((f, i): FlightLeg => {
      const departLocal = f.departure_airport.time.replace(' ', 'T');
      const [from, to] = [f.departure_airport, f.arrival_airport];
      const recorded = recordedFacts({ airline: f.airline, number: f.flight_number, from: from.id, to: to.id, departLocal });
      const layover = found.layovers?.[i];
      return {
        airline: f.airline, number: f.flight_number, ...recorded,
        ...(f.airplane ? { aircraft: { names: [f.airplane], basis: 'listed' } } : {}),
        from: { code: from.id, name: airportByCode(from.id)?.name ?? from.name },
        to: { code: to.id, name: airportByCode(to.id)?.name ?? to.name },
        departLocal, arriveLocal: to.time.replace(' ', 'T'), durationMin: f.duration,
        ...(layover ? { layoverMin: layover.duration } : {}),
      };
    });
    const cabins = [...new Set(found.flights.map((f) => f.travel_class).filter(Boolean))];
    return {
      offerId: serviceKey, provider: this.name, mode: 'flight', serviceKey,
      serviceName: `${[...new Set(found.flights.map((f) => f.airline))].join(' and ')} ${numbers.join(', ')}`,
      from: pair.from, to: pair.to, departAt, arriveAt, distanceKm: flownKm([...found.flights.map((f) => f.departure_airport.id), last.arrival_airport.id]),
      fare: money(found.price, currency),
      quote: { kind: 'live', note: `Price on Google Flights at ${iso(Date.now()).slice(11, 16)} UTC.` },
      timing: { kind: 'live', note: 'From Google Flights, local to each airport.' },
      ...(link?.startsWith('https://www.google.') ? { link: { url: link, label: 'See this search on Google Flights' } } : {}),
      flights,
      facts: [{ label: 'Cabin', value: cabins.join(', ') || 'Economy' }, { label: 'Bags', value: 'May cost extra' }],
    };
  }
}
