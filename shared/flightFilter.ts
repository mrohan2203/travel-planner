/** Narrows down and sorts a list of flights. */
import type { ListedFlight, Money } from './types.ts';

export type DayPart = 'early' | 'morning' | 'afternoon' | 'evening';
export const DAY_PARTS: Record<DayPart, { name: string; from: number; before: number }> = {
  early: { name: 'Early morning', from: 0, before: 5 },
  morning: { name: 'Morning', from: 5, before: 12 },
  afternoon: { name: 'Afternoon', from: 12, before: 18 },
  evening: { name: 'Evening', from: 18, before: 24 },
};

export const SORTS = {
  recommended: 'Recommended', cheapest: 'Price, lowest first', dearest: 'Price, highest first', shortest: 'Travel time, shortest first', longest: 'Travel time, longest first',
  'departs-first': 'Departure, earliest first', 'departs-last': 'Departure, latest first', 'arrives-first': 'Arrival, earliest first', 'arrives-last': 'Arrival, latest first',
} as const;
export type Sort = keyof typeof SORTS;

/** The filters where any number of answers can be ticked. A flight passes when it has one of them. */
const VALUES = {
  /** 2 stands for two or more. */
  stops: (f: ListedFlight) => [String(Math.min(2, stopsOf(f)))],
  airlines: (f: ListedFlight) => legs(f).map((leg) => leg.airline),
  departs: (f: ListedFlight) => [dayPart(departLocal(f))],
  arrives: (f: ListedFlight) => [dayPart(arriveLocal(f))],
  from: (f: ListedFlight) => [f.from.code ?? f.from.label],
  to: (f: ListedFlight) => [f.to.code ?? f.to.label],
  via: (f: ListedFlight) => legs(f).slice(1).map((leg) => leg.from.code),
};
/** The filters that are on or off. */
const TESTS = {
  cabinBag: (f: ListedFlight) => (f.bags?.cabin ?? 0) > 0,
  checkedBag: (f: ListedFlight) => (f.bags?.checked ?? 0) > 0,
  /** One booking covers every flight, so a missed connection is the airline's problem. */
  oneTicket: (f: ListedFlight) => legs(f).length <= 1 || f.oneTicket === true,
  live: (f: ListedFlight) => f.quote.kind === 'live',
};
export type ListName = keyof typeof VALUES;
export type TestName = keyof typeof TESTS;

export type FlightFilter = Record<ListName, string[]> & Record<TestName, boolean> & { maxMin?: number };
export const NO_FILTER: FlightFilter = { stops: [], airlines: [], departs: [], arrives: [], from: [], to: [], via: [], cabinBag: false, checkedBag: false, oneTicket: false, live: false };

const legs = (f: ListedFlight) => f.flights ?? [];
export const stopsOf = (f: ListedFlight) => Math.max(0, legs(f).length - 1);
/** The clocks at the two airports, such as "2027-02-10T18:16". */
export const departLocal = (f: ListedFlight) => legs(f)[0]?.departLocal ?? f.departAt;
export const arriveLocal = (f: ListedFlight) => legs(f).at(-1)?.arriveLocal ?? f.arriveAt;
/** Calendar days between the departure and the arrival, each by its own clock. */
export const daysLater = (f: ListedFlight) => Math.round((Date.parse(arriveLocal(f).slice(0, 10)) - Date.parse(departLocal(f).slice(0, 10))) / 86_400_000);
export const airlinesOf = (f: ListedFlight) => [...new Set(VALUES.airlines(f))];

function dayPart(local: string): DayPart {
  const hour = Number(local.slice(11, 13));
  return (Object.keys(DAY_PARTS) as DayPart[]).find((part) => hour < DAY_PARTS[part].before)!;
}

/** `except` leaves one filter out, to count what each of its answers would give. */
function passes(f: ListedFlight, filter: FlightFilter, except?: keyof FlightFilter): boolean {
  return (Object.keys(VALUES) as ListName[]).every((name) => name === except || !filter[name].length || VALUES[name](f).some((v) => filter[name].includes(v)))
    && (Object.keys(TESTS) as TestName[]).every((name) => name === except || !filter[name] || TESTS[name](f))
    && (except === 'maxMin' || filter.maxMin === undefined || f.durationMin <= filter.maxMin);
}
export const filterFlights = (list: ListedFlight[], filter: FlightFilter) => list.filter((f) => passes(f, filter));
export const filtersOn = (filter: FlightFilter): number =>
  (Object.keys(VALUES) as ListName[]).reduce((n, name) => n + filter[name].length, 0) + (Object.keys(TESTS) as TestName[]).filter((name) => filter[name]).length + (filter.maxMin === undefined ? 0 : 1);

/** The filter for a new list of the same trip: what no flight there has is dropped, because it could not be unticked. */
export function carryOver(filter: FlightFilter, list: ListedFlight[]): FlightFilter {
  const next = { ...filter };
  for (const name of Object.keys(VALUES) as ListName[]) next[name] = filter[name].filter((v) => list.some((f) => VALUES[name](f).includes(v)));
  for (const name of Object.keys(TESTS) as TestName[]) next[name] = filter[name] && list.some(TESTS[name]);
  if (filter.maxMin !== undefined && !list.some((f) => f.durationMin <= filter.maxMin!)) delete next.maxMin;
  return next;
}

const isLive = (f: ListedFlight) => f.quote.kind === 'live';
const price = (f: ListedFlight) => f.fareInDisplayCurrency.amountMinor;
/** The flight with the lowest price on sale. An estimate counts only when nothing is on sale. */
export function lowestOf(list: ListedFlight[]): ListedFlight | undefined {
  const live = list.filter(isLive);
  return (live.length ? live : list).reduce<ListedFlight | undefined>((best, f) => (!best || price(f) < price(best) ? f : best), undefined);
}

export interface Answer {
  value: string;
  /** Flights that ticking this one leaves, with the other filters as they are. */
  count: number;
  from?: Money;
}
const answer = (value: string, found: ListedFlight[]): Answer => ({ value, count: found.length, ...(found.length ? { from: lowestOf(found)!.fareInDisplayCurrency } : {}) });

/** Every answer that some flight in the list has, whether or not the other filters leave any. */
export function answersFor(list: ListedFlight[], filter: FlightFilter, name: ListName): Answer[] {
  const left = list.filter((f) => passes(f, filter, name));
  const all = [...new Set(list.flatMap(VALUES[name]))].map((value) => answer(value, left.filter((f) => VALUES[name](f).includes(value))));
  if (name === 'stops') return all.sort((a, b) => Number(a.value) - Number(b.value));
  if (name === 'departs' || name === 'arrives') return all.sort((a, b) => DAY_PARTS[a.value as DayPart].before - DAY_PARTS[b.value as DayPart].before);
  return all.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}
/** Undefined when the filter would not change anything, because every flight passes or none does. */
export function answerTo(list: ListedFlight[], filter: FlightFilter, name: TestName): Answer | undefined {
  const can = list.filter(TESTS[name]).length;
  if (!can || can === list.length) return undefined;
  return answer(name, list.filter((f) => TESTS[name](f) && passes(f, filter, name)));
}

/** The list comes in the recommended order, which ties keep. */
export function sortFlights(list: ListedFlight[], sort: Sort): ListedFlight[] {
  const by: Record<Sort, (a: ListedFlight, b: ListedFlight) => number> = {
    recommended: () => 0,
    // A price that is not on sale must not come out as the cheapest.
    cheapest: (a, b) => Number(isLive(b)) - Number(isLive(a)) || price(a) - price(b),
    dearest: (a, b) => Number(isLive(b)) - Number(isLive(a)) || price(b) - price(a),
    shortest: (a, b) => a.durationMin - b.durationMin,
    longest: (a, b) => b.durationMin - a.durationMin,
    'departs-first': (a, b) => Date.parse(a.departAt) - Date.parse(b.departAt),
    'departs-last': (a, b) => Date.parse(b.departAt) - Date.parse(a.departAt),
    'arrives-first': (a, b) => Date.parse(a.arriveAt) - Date.parse(b.arriveAt),
    'arrives-last': (a, b) => Date.parse(b.arriveAt) - Date.parse(a.arriveAt),
  };
  return [...list].sort(by[sort]);
}
