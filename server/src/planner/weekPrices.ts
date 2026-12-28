/** The lowest flight price on each of seven days, for the route and party of a plan on screen. */
import type { Itinerary, Journey, Money, WeekPrices } from '../../../shared/types.ts';
import { ANY_TIME, askedDay } from '../../../shared/trip.ts';
import type { FlightProvider } from '../providers/types.ts';
import type { TimingBuffers } from '../rules/thresholds.ts';
import { convert } from '../util/money.ts';
import { iso, localDate, minutesBetween } from '../util/time.ts';
import { checkInMinutes } from './legs.ts';

const DAYS = 7;
const DAY_MS = 86_400_000;
const LAST_MINUTE = 23 * 60;

export const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);

interface Leg {
  pairs: { from: Journey['from']; to: Journey['to'] }[];
  /** Days from the date asked for to the date of the flight, for one that leaves after midnight. */
  offset: number;
  notBefore: number;
}

/** The airports of the flights on offer, and the earliest one the traveller can be on. */
function legOf({ segments, flightOptions, direction }: Journey, itinerary: Itinerary, buffers: TimingBuffers): Leg | undefined {
  const { request } = itinerary;
  const plans = flightOptions?.map((o) => o.segments) ?? [segments];
  const flights = plans.flatMap((plan) => plan.filter((s) => s.mode === 'flight').map((flight) => ({ flight, first: plan[0]! })));
  if (!flights.length) return undefined;
  const pairs = [...new Map(flights.map(({ flight: f }) => [`${f.from.code}${f.to.code}`, { from: f.from, to: f.to }])).values()];
  // The ride to the airport is timed to the flight, so it and check-in are all that comes first.
  const lead = Math.min(...flights.map(({ flight, first }) => (first === flight ? checkInMinutes(flight.from, flight.to, buffers) : minutesBetween(first.departAt, flight.departAt))));
  const [hour, minute] = request.earliestTime.split(':').map(Number) as [number, number];
  const asked = askedDay(request, direction);
  const { flight } = flights[0]!;
  return { pairs, offset: daysBetween(asked, localDate(flight.departAt, flight.from.timeZone)), notBefore: request.earliestTime === ANY_TIME ? 0 : Math.min(hour * 60 + minute + lead, LAST_MINUTE) };
}

/** False for a multi-city trip, whose days do not move together. False too for a trip without flights, or one planned back from an arrival time, where the day to leave is not the day asked for. */
export const canCompareWeek = ({ request, journeys }: Itinerary, flights: FlightProvider): boolean =>
  flights.lowestByDay !== undefined && !request.arriveBy && request.tripType !== 'multi-city' && journeys.every((j) => j.segments.some((s) => s.mode === 'flight'));

/** `start` is the first of the seven days. Without it, the day of the trip is in the middle. A round trip moves as a whole. */
export async function weekPrices(itinerary: Itinerary, flights: FlightProvider, buffers: TimingBuffers, { start, today, last }: { start?: string; today: string; last: string }): Promise<WeekPrices | undefined> {
  if (!canCompareWeek(itinerary, flights)) return undefined;
  const { request, rates } = itinerary;
  const wanted = start ?? shift(request.departDate, -Math.floor(DAYS / 2));
  // Always seven days: near today or the last day on sale, the week moves instead of getting shorter.
  const latest = shift(last, 1 - DAYS);
  const first = wanted < today ? today : wanted > latest ? latest : wanted;
  const dates = Array.from({ length: DAYS }, (_, i) => shift(first, i));
  const stay = request.returnDate ? daysBetween(request.departDate, request.returnDate) : 0;
  const { bags, travellers, cabin, currency } = request;

  const legs = await Promise.all(itinerary.journeys.map(async (journey) => {
    const { pairs, offset, notBefore } = legOf(journey, itinerary, buffers)!;
    const move = offset + (journey.direction === 'return' ? stay : 0);
    const lowest = await flights.lowestByDay!({ pairs, dates: dates.map((d) => shift(d, move)), notBefore, background: true, ...(bags ? { bags } : {}), ...(travellers ? { travellers } : {}), ...(cabin ? { cabin } : {}) });
    // The search for the day can miss a flight that the plan on screen already offers.
    for (const { segments } of journey.flightOptions ?? [journey]) {
      const flight = segments.find((s) => s.mode === 'flight');
      if (!flight || flight.oneTicket === false || flight.provider !== flights.name || (flight.sellers?.[0]?.quote ?? flight.quote).kind !== 'live') continue;
      const day = localDate(flight.departAt, flight.from.timeZone);
      const fare = flight.sellers?.[0]?.fare ?? flight.fare;
      const known = lowest[day];
      if (!known || convert(fare, currency, rates).amountMinor < convert(known, currency, rates).amountMinor) lowest[day] = fare;
    }
    return dates.map((d) => lowest[shift(d, move)]);
  }));
  const total = (prices: (Money | null | undefined)[]): Money | null | undefined => {
    if (prices.some((p) => p === undefined)) return undefined;
    if (prices.some((p) => p === null)) return null;
    return { currency, amountMinor: prices.reduce((sum, p) => sum + convert(p!, currency, rates).amountMinor, 0) };
  };
  return {
    source: flights.name, checkedAt: iso(Date.now()),
    days: dates.map((departDate, i) => {
      const price = total(legs.map((prices) => prices[i]));
      return { departDate, ...(request.returnDate ? { returnDate: shift(departDate, stay) } : {}), ...(price === undefined ? {} : { price }) };
    }),
  };
}
