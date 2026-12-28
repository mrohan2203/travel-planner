/** Picks the two or three flights to offer: the cheapest, the fastest, one on a single airline and the one with the fewest stops. */
import type { FlightLabel, Offer } from '../../../shared/types.ts';
import { separateAt } from '../data/alliances.ts';
import { siteOf } from '../data/airlineSites.ts';
import { LATE_LIMITS } from '../rules/thresholds.ts';
import { localDate, minutesBetween, ms } from '../util/time.ts';

export const MAX_FLIGHT_OPTIONS = 3;
/** Over twice as long as the fastest, plus this, is only worth offering at a price that is really on sale. */
const MAX_EXTRA_MIN = 6 * 60;

export interface FlightCandidate {
  offer: Offer;
  usd: number;
  /** Lower is better, all things considered. See LegPlanner.score. */
  score: number;
}

export interface FlightPick<T> {
  candidate: T;
  labels: FlightLabel[];
}

const minutes = ({ offer }: FlightCandidate) => minutesBetween(offer.departAt, offer.arriveAt);
const stops = ({ offer }: FlightCandidate) => (offer.flights?.length ?? 1) - 1;
const airlines = ({ offer }: FlightCandidate) => new Set(offer.flights?.map((leg) => leg.airline)).size;
/** The airline's own site can be opened with this trip in it. */
const opensOnAirline = (c: FlightCandidate) => airlines(c) === 1 && siteOf(c.offer.flights![0]!)?.trip !== undefined;

/** Too little time to collect bags and check in again, with nobody to rebook a traveller who misses the second flight. */
const riskyChange = ({ offer }: FlightCandidate) =>
  (offer.flights ?? []).some((leg, i) => separateAt(offer, i) && (leg.layoverMin ?? Infinity) < LATE_LIMITS.separateTicketsChangeMin);

/** More than this in one list helps nobody, and every plan is saved with it. */
const MOST_LISTED = 80;

/** Changes that are too short are only worth it when there is nothing else. */
function safest<T extends FlightCandidate>(all: T[]): T[] {
  const safe = all.filter((c) => !riskyChange(c));
  return safe.length ? safe : all;
}

const dayOf = ({ offer }: FlightCandidate) => localDate(offer.departAt, offer.from.timeZone);

/** Every flight worth showing on the day of the best one, sorted by score like the flights that come in. */
export function listFlights<T extends FlightCandidate>(all: T[]): T[] {
  const ranked = safest(all);
  return withoutRepeats(ranked).filter((c) => dayOf(c) === dayOf(ranked[0]!)).slice(0, MOST_LISTED);
}

/**
 * Takes flights sorted by score and returns the picks, best score first. A
 * flight that wins on several counts comes once, with all its labels. Spare
 * places go to the best flight overall, then to others at other times of day.
 */
export function chooseFlights<T extends FlightCandidate>(all: T[]): FlightPick<T>[] {
  const ranked = safest(all);
  const best = ranked[0];
  if (!best) return [];
  const sameDay = withoutRepeats(ranked).filter((c) => dayOf(c) === dayOf(best));
  const longest = 2 * Math.min(...sameDay.map(minutes)) + MAX_EXTRA_MIN;
  const flights = sameDay.filter((c) => (c.offer.quote.kind === 'live' || minutes(c) <= longest) && !sameDay.some((other) => beats(other, c)));

  // An estimated price must not beat a price that is on sale.
  const live = flights.filter((c) => c.offer.quote.kind === 'live');
  const priced = live.length ? live : flights;
  const lowest = (list: T[], value: (c: T) => number) => Math.min(...list.map(value));
  const [usd, shortest, fewest] = [lowest(priced, (c) => c.usd), lowest(flights, minutes), lowest(flights, stops)];
  const wins: [FlightLabel, (c: T) => boolean][] = [
    ['cheapest', (c) => priced.includes(c) && c.usd === usd],
    ['fastest', (c) => minutes(c) === shortest],
    ['one-airline', (c) => airlines(c) === 1],
    ['fewest-stops', (c) => stops(c) === fewest],
  ];

  const picked = new Set<T>();
  for (const [label, won] of wins) {
    if (picked.size === MAX_FLIGHT_OPTIONS) break;
    // Offer one that can be booked on the airline's own site, if there is any.
    const wanted = label === 'one-airline' && priced.some(opensOnAirline) ? (c: T) => priced.includes(c) && opensOnAirline(c) : won;
    const winner = [...picked].some(wanted) ? undefined : flights.find(wanted);
    if (winner) picked.add(winner);
  }
  if (picked.size < MAX_FLIGHT_OPTIONS) picked.add(best);
  for (const c of flights) {
    if (picked.size === MAX_FLIGHT_OPTIONS) break;
    if (![...picked].some((p) => p.offer.departAt === c.offer.departAt)) picked.add(c);
  }

  const chosen = flights.filter((c) => picked.has(c));
  const lead = chosen[0]!;
  // A label says nothing when every flight on offer earns it.
  const telling = wins.filter(([, won]) => chosen.length === 1 || !chosen.every(won));
  return chosen.map((candidate) => {
    const labels = telling.filter(([, won]) => won(candidate)).map(([label]) => label);
    if (!labels.length && chosen.length > 1) {
      labels.push(candidate === lead ? 'good-balance' : ms(candidate.offer.departAt) < ms(lead.offer.departAt) ? 'leaves-earlier' : 'leaves-later');
    }
    return { candidate, labels };
  });
}

/** No reason to take the second flight: the first leaves no earlier, lands no later, costs no more and has no more stops or airlines. */
function beats(a: FlightCandidate, b: FlightCandidate): boolean {
  if (a === b || a.offer.from.code !== b.offer.from.code || a.offer.to.code !== b.offer.to.code) return false;
  // An estimate proves nothing about a price that is on sale.
  if (b.offer.quote.kind === 'live' && a.offer.quote.kind !== 'live') return false;
  if (opensOnAirline(b) && !opensOnAirline(a)) return false;
  const [leaves, lands] = [ms(a.offer.departAt) - ms(b.offer.departAt), ms(b.offer.arriveAt) - ms(a.offer.arriveAt)];
  const better = [leaves, lands, b.usd - a.usd, stops(b) - stops(a), airlines(b) - airlines(a)];
  return better.every((n) => n >= 0) && leaves + lands > 0;
}

/** Partner airlines sell the same flight under their own numbers. Only the best of those is kept. */
function withoutRepeats<T extends FlightCandidate>(ranked: T[]): T[] {
  const seen = new Set<string>();
  return ranked.filter(({ offer }) => {
    const path = [...(offer.flights?.map((f) => `${f.from.code}${f.departLocal}`) ?? []), offer.from.code, offer.departAt, offer.to.code, offer.arriveAt].join();
    return !seen.has(path) && seen.add(path);
  });
}
