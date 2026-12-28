import type { Bags, Cabin, FlightLeg, Offer, Place, Travellers } from '../../../../shared/types.ts';
import { airportByCode, scheduledFlights, sellersOn, timeZoneAt } from '../../data/world.ts';
import { distanceKm } from '../../util/geo.ts';
import { atLocal, iso, localDate, MINUTE, ms } from '../../util/time.ts';
import { MockBookable, type MockOptions } from '../mock/support.ts';
import type { FlightProvider, SearchEffort } from '../types.ts';

export type FlightQuery = { pairs: { from: Place; to: Place }[]; departAfter: string; bags?: Bags; travellers?: Travellers; cabin?: Cabin; fresh?: boolean } & SearchEffort;

/** Searches can cost money or load a free service, so the same question is not asked twice in this time. */
const CACHE_MS = 15 * MINUTE;
const DAYS_TO_TRY = 2;

/**
 * What every live flight source shares: a short memory of past answers, a look
 * at the next day when nothing is left, and labelled estimates when the source
 * has no answer. These sources only search, so booking stays simulated.
 */
export abstract class LiveFlightProvider<Answer> extends MockBookable implements FlightProvider {
  readonly live = true;
  protected readonly prefix = 'FLT';
  private readonly fallback: FlightProvider;
  private readonly cache = new Map<string, { at: number; answer: Promise<Answer> }>();

  constructor(fallback: FlightProvider, options: MockOptions = {}) {
    super(options);
    this.fallback = fallback;
  }

  /** Flights on one local date, given as YYYY-MM-DD. */
  protected abstract searchDate(query: FlightQuery, date: string): Promise<Offer[]>;

  async search(query: FlightQuery): Promise<Offer[]> {
    if (!query.pairs.length) return [];
    let failed = false;
    let problem = 'No live fares were found for this trip.';
    try {
      for (let day = 0; day < DAYS_TO_TRY; day++) {
        const date = localDate(iso(ms(query.departAfter) + day * 1440 * MINUTE), query.pairs[0]!.from.timeZone);
        const offers = (await this.searchDate(query, date)).filter((o) => ms(o.departAt) >= ms(query.departAfter));
        if (offers.length) return [...offers, ...(await this.missingDirect(query, offers))];
      }
    } catch (error) {
      console.error(`Live fares are unavailable, so estimates are shown. ${(error as Error).message}`);
      failed = true;
      problem = `Live fares could not be loaded. ${(error as Error).message}`;
    }
    return (await this.fallback.search(query)).map((offer) => ({
      ...offer, quote: { ...offer.quote, note: `${problem} ${offer.quote.note}`, ...(failed ? { liveFailed: true } : {}) },
    }));
  }

  /**
   * Live sources leave some airlines out, British Airways on Kiwi.com for one.
   * A direct flight should not lose to a detour because of that, so when the
   * source lists none, the recorded ones are offered at an estimated price.
   */
  private async missingDirect(query: FlightQuery, live: Offer[]): Promise<Offer[]> {
    // The first flights are followed by the rest, which may have a live direct one.
    if (query.effort === 'first' || live.some(isDirect)) return [];
    return (await this.fallback.search(query))
      .filter((o) => isDirect(o) && o.timing?.kind === 'recorded')
      .map((o) => ({ ...o, quote: { ...o.quote, note: `${this.name} does not list this direct flight. ${o.quote.note}` } }));
  }

  protected remember(key: string, ask: () => Promise<Answer>, fresh = false): Promise<Answer> {
    for (const [old, { at }] of this.cache) if (Date.now() - at >= CACHE_MS) this.cache.delete(old);
    const hit = this.cache.get(key);
    if (hit && !fresh) return hit.answer;
    const answer = ask();
    this.cache.set(key, { at: Date.now(), answer });
    answer.catch(() => { if (this.cache.get(key)?.answer === answer) this.cache.delete(key); });
    return answer;
  }
}

const isDirect = (offer: Offer) => offer.flights?.length === 1;

/** A local clock time such as "2027-02-10T18:25", as a UTC instant. */
export const localToUtc = (time: string, zone: string) => atLocal(time.slice(0, 10), time.slice(11, 16), zone);

export function flownKm(stops: string[]): number {
  const airports = stops.map(airportByCode).filter((a) => a !== undefined);
  return airports.slice(1).reduce((total, airport, i) => total + distanceKm(airports[i]!, airport), 0);
}

/** Recorded times are typical ones, so the same flight can be this far from its published time. */
const SAME_FLIGHT_MIN = 15;

/**
 * What the recorded timetable adds to a flight on sale: the usual aircraft, and
 * who probably flies it. Airlines sell seats on each other's flights, such as
 * KLM on Delta's from New York to London.
 */
export function recordedFacts(
  { airline, number, from, to, departLocal }: Pick<FlightLeg, 'airline' | 'departLocal'> & { number: string; from: string; to: string },
): Pick<FlightLeg, 'aircraft' | 'flownBy'> {
  const airport = airportByCode(from);
  if (!airport) return {};
  const minute = Number(departLocal.slice(11, 13)) * 60 + Number(departLocal.slice(14, 16));
  const recorded = scheduledFlights(from, to, localToUtc(departLocal, timeZoneAt(airport)));
  const near = recorded.filter((f) => Math.abs(((f.departs - minute + 2160) % 1440) - 720) <= SAME_FLIGHT_MIN);
  const sellers = sellersOn(from, to);
  const sold = sellers.length > 0 && !sellers.includes(airline);

  const flying = new Set(near.map((f) => f.airline));
  const same = recorded.filter((f) => f.number === number);
  const candidates = same.length ? same : sold ? (flying.size === 1 ? near : []) : near.filter((f) => f.airline === airline);
  // Several flights can fit. Name an aircraft only when they agree.
  const types = new Set(candidates.map((f) => f.aircraft.join()));
  const names = types.size === 1 ? candidates[0]!.aircraft : [];
  return {
    ...(names.length ? { aircraft: { names, basis: 'usual' } } : {}),
    ...(sold ? { flownBy: flying.size === 1 ? [...flying][0]! : 'A partner airline' } : {}),
  };
}
