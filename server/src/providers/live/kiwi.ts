/**
 * Live flights and fares from Kiwi.com's public search server, mcp.kiwi.com. It
 * needs no key. Kiwi.com offers it for AI assistants through the Model Context
 * Protocol, and a search is a single JSON-RPC call. It cannot book: each result
 * links to Kiwi.com instead.
 */
import { z } from 'zod';
import type { Bags, Cabin, FlightLeg, Money, Offer, Travellers } from '../../../../shared/types.ts';
import { ONE_ADULT, seatsOf } from '../../../../shared/party.ts';
import { currencyOf } from '../../data/countries.ts';
import { airlineByCode, airportByCode, routesFrom } from '../../data/world.ts';
import { money } from '../../util/money.ts';
import { iso, localDate, localMinutes, minutesBetween, ms } from '../../util/time.ts';
import type { WeekQuery } from '../types.ts';
import { flownKm, LiveFlightProvider, localToUtc, recordedFacts, type FlightQuery } from './liveFlights.ts';

const URL = 'https://mcp.kiwi.com';
/** Currencies the app quotes in that Kiwi.com refuses. */
const NOT_OFFERED = new Set(['KES']);
const MAX_STOPS = 2;
/** Economy is not sent, because Kiwi.com assumes it. */
const CABIN_CODE: Record<Cabin, string | undefined> = { economy: undefined, premium: 'W', business: 'C', first: 'F' };
const inCabin = (cabin: Cabin = 'economy') => (CABIN_CODE[cabin] ? { cabinClass: CABIN_CODE[cabin] } : {});
/** An answer normally takes a second or two. */
const TIMEOUT_MS = 15_000;

const localTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d/);
const segment = z.object({
  from: z.string(), to: z.string(), fromName: z.string().optional(), toName: z.string().optional(), departureTime: localTime, arrivalTime: localTime,
  durationSeconds: z.number(), carrier: z.string(), carrierName: z.string(), flightNumber: z.string(), cabinClass: z.string().optional(),
});
const itinerary = z.object({
  price: z.number().positive(),
  bookingUrl: z.string().optional(),
  baggage: z.object({ personalItem: z.number(), cabinBag: z.number(), checkedBag: z.number() }).partial().optional(),
  outbound: z.object({ segments: z.array(segment).min(1) }),
});
const result = z.object({ currency: z.string().nullish(), error: z.string().nullish(), itineraries: z.array(z.unknown()).default([]) });
type Answer = z.infer<typeof result>;

export class KiwiProvider extends LiveFlightProvider<Answer> {
  readonly name = 'Kiwi.com';
  readonly searchesInParts = true;

  protected async searchDate({ pairs, departAfter, bags: wanted, travellers: party = ONE_ADULT, cabin, fresh, effort, background }: FlightQuery, date: string): Promise<Offer[]> {
    const origin = pairs[0]!.from;
    const request = {
      ...trip(pairs, date),
      // Only the best few come back, so leave out flights the traveller could not reach.
      dtime_from: date === localDate(departAfter, origin.timeZone) ? Math.floor(localMinutes(departAfter, origin.timeZone) / 60) : 0,
      sort: 'quality',
      ...people(party, wanted), ...inCabin(cabin),
    };
    const find = async (maxStops: number, more: { allow_self_transfer?: false; sort?: 'price' } = {}) => {
      const asked = { ...request, max_sector_stopovers: maxStops, ...more };
      const answer = await this.remember(JSON.stringify(asked), () => ask(asked, background), fresh);
      return answer.itineraries
        .map((found) => itinerary.safeParse(found))
        .map((parsed) => (parsed.success ? toOffer(parsed.data, pairs, answer.currency ?? request.currency, seatsOf(party), cabin) : undefined))
        .filter((offer): offer is Offer => offer !== undefined && ms(offer.departAt) >= ms(departAfter));
    };
    if (effort) {
      // The best and the cheapest on one ticket. Kiwi.com answers only some of the calls it gets, so every search saved is time saved.
      const searches = [find(MAX_STOPS, { allow_self_transfer: false }), find(MAX_STOPS, { allow_self_transfer: false, sort: 'price' })];
      const found = effort === 'first' ? await firstOf(searches) : (await Promise.allSettled(searches)).flatMap((o) => (o.status === 'fulfilled' ? o.value : []));
      if (found.length) return unique(found.map(onOneTicket));
      // Some trips are only sold on separate tickets, so nothing yet is no answer.
    }
    // Kiwi.com sends 15 results at most. Flights with fewer stops can be crowded
    // out of the main list, so they are also asked for by themselves.
    // Any one of these can fail by itself, so what the others found is still used.
    // The best 15 can leave out the lowest fare, so the cheapest on one ticket are a search of their own.
    // By default Kiwi.com mixes in trips on separate tickets without marking them, so trips on one ticket are asked for too.
    // Where no airline is known to fly direct, a search for direct flights is a wasted one. A new route would still be in the other lists.
    const flownDirect = pairs.some(({ from, to }) => routesFrom(from.code!)[to.code!]);
    const [nonstop, oneTicket, lowest, any, oneStop] = await Promise.allSettled([
      flownDirect ? find(0) : [], find(MAX_STOPS, { allow_self_transfer: false }), find(MAX_STOPS, { allow_self_transfer: false, sort: 'price' }), find(MAX_STOPS), flownDirect ? [] : find(1),
    ] as const);
    const refused = [nonstop, oneTicket, lowest, any, oneStop].find((o) => o.status === 'rejected' && !(o.reason instanceof Hiccup));
    if (refused?.status === 'rejected') throw refused.reason;
    const direct = nonstop.status === 'fulfilled' ? nonstop.value : [];
    const others = [any, oneStop, ...(direct.length || !flownDirect ? [] : await Promise.allSettled([find(1)]))];
    const offers = [...direct, ...others.flatMap((o) => (o.status === 'fulfilled' ? o.value : []))]
      .map((o) => (oneTicket.status === 'fulfilled' && changes(o) ? { ...o, oneTicket: false } : o));
    // Last, because the later of two equal flights is kept.
    const together = [lowest, oneTicket].flatMap((o) => (o.status === 'fulfilled' ? o.value : []));
    offers.push(...together.map(onOneTicket));
    const failed = [...others, nonstop, oneTicket, lowest].find((o) => o.status === 'rejected');
    if (!offers.length && failed?.status === 'rejected') throw failed.reason;
    return unique(offers);
  }

  /** One small search around the flight's own hour, so that it is among the 15 results. */
  async priceWithBags(flight: Offer, bags: Bags, party: Travellers = ONE_ADULT): Promise<Offer | undefined> {
    const pairs = [{ from: flight.from, to: flight.to }];
    const zone = flight.from.timeZone;
    const hour = Math.floor(localMinutes(flight.departAt, zone) / 60);
    const asked = {
      ...trip(pairs, localDate(flight.departAt, zone)), dtime_from: hour, dtime_to: Math.min(hour + 1, 23), sort: 'price',
      max_sector_stopovers: (flight.flights?.length ?? 1) - 1, ...(flight.oneTicket ? { allow_self_transfer: false } : {}), ...people(party, bags), ...inCabin(flight.cabin),
    };
    const answer = await this.remember(JSON.stringify(asked), () => ask(asked));
    for (const found of answer.itineraries) {
      const parsed = itinerary.safeParse(found);
      const offer = parsed.success && toOffer(parsed.data, pairs, answer.currency ?? asked.currency, seatsOf(party), flight.cabin);
      if (offer && offer.serviceKey === flight.serviceKey) return offer;
    }
    return undefined;
  }

  /**
   * The lowest fare on one ticket for each day. One search covers the whole
   * week, but Kiwi.com sends 15 results at most, so a cheap day can crowd out a
   * dear one. The days it leaves out are then searched one by one.
   */
  async lowestByDay(query: WeekQuery): Promise<Record<string, Money | null>> {
    return Object.fromEntries(Object.entries(await this.cheapestByDay(query)).map(([day, offer]) => [day, offer && offer.fare]));
  }

  /** The flights that have those fares. */
  async cheapestByDay({ pairs, dates, notBefore, bags, travellers: party = ONE_ADULT, cabin, background }: WeekQuery): Promise<Record<string, Offer | null>> {
    const lowest: Record<string, Offer | null> = {};
    const read = async (from: string, to: string) => {
      const asked = {
        ...trip(pairs, from), ...(to === from ? {} : { departureDateTo: dayMonthYear(to) }), dtime_from: Math.floor(notBefore / 60),
        sort: 'price', max_sector_stopovers: MAX_STOPS, allow_self_transfer: false, ...people(party, bags), ...inCabin(cabin),
      };
      const answer = await this.remember(JSON.stringify(asked), () => ask(asked, background));
      for (const found of answer.itineraries) {
        const parsed = itinerary.safeParse(found);
        const offer = parsed.success && toOffer(parsed.data, pairs, answer.currency ?? asked.currency, seatsOf(party), cabin);
        if (!offer || localMinutes(offer.departAt, offer.from.timeZone) < notBefore) continue;
        const day = localDate(offer.departAt, offer.from.timeZone);
        if (!lowest[day] || offer.fare.amountMinor < lowest[day].fare.amountMinor) lowest[day] = offer;
      }
    };
    const [first, last] = [dates[0]!, dates.at(-1)!];
    await read(first, last).catch(() => {});
    const checks = await Promise.allSettled(dates.filter((day) => !lowest[day]).map(async (day) => {
      await read(day, day);
      lowest[day] ??= null;
    }));
    const failure = checks.find((c) => c.status === 'rejected');
    if (failure && !Object.keys(lowest).length) throw failure.reason;
    return lowest;
  }
}

const dayMonthYear = (date: string) => date.split('-').reverse().join('/');

function trip(pairs: FlightQuery['pairs'], date: string) {
  const codes = (places: { code?: string }[]) => [...new Set(places.map((p) => p.code!))].sort().join(',');
  const local = currencyOf(pairs[0]!.from.countryCode);
  return {
    flyFrom: codes(pairs.map((p) => p.from)), flyTo: codes(pairs.map((p) => p.to)),
    departureDate: dayMonthYear(date), currency: NOT_OFFERED.has(local) ? 'USD' : local,
  };
}

/** Kiwi.com adds each airline's bag price to the fare. */
const people = (party: Travellers, wanted?: Bags) => ({
  ...(wanted?.cabin ? { adults_hand_bags: each(party.adults, wanted.cabin), ...(party.children ? { children_hand_bags: each(party.children, wanted.cabin) } : {}) } : {}),
  ...(wanted?.checked ? { adults_hold_bags: each(party.adults, wanted.checked), ...(party.children ? { children_hold_bags: each(party.children, wanted.checked) } : {}) } : {}),
  ...(party.adults > 1 ? { adults: party.adults } : {}), ...(party.children ? { children: party.children } : {}), ...(party.infants ? { infants: party.infants } : {}),
});

/** Kiwi.com wants the bags of each person listed. */
const each = (people: number, bags: number): number[] => Array.from({ length: people }, () => bags);
const changes = (offer: Offer) => (offer.flights?.length ?? 1) > 1;
const onOneTicket = (o: Offer): Offer =>
  (changes(o) ? { ...o, oneTicket: true, facts: [...o.facts!.filter((f) => f.label !== 'Different airlines'), { label: 'Tickets', value: 'One for the whole trip' }] } : o);
/** How long the first search that finds flights waits for the others. */
const WAIT_FOR_OTHERS_MS = 1500;

/** What is found by shortly after the first search that finds anything. The others finish by themselves, and are remembered. */
async function firstOf(searches: Promise<Offer[]>[]): Promise<Offer[]> {
  const found: Offer[][] = searches.map(() => []);
  const all = Promise.allSettled(searches.map(async (search, i) => { found[i] = await search; }));
  const enough = Promise.any(searches.map(async (search) => { if (!(await search).length) throw new Error('Nothing found.'); }))
    .then(() => new Promise<void>((resolve) => setTimeout(resolve, WAIT_FOR_OTHERS_MS)), () => all);
  await Promise.race([all, enough]);
  return found.flat();
}
const unique = (offers: Offer[]) => [...new Map(offers.map((offer) => [offer.offerId, offer])).values()];

/** A fault that may be gone a moment later, unlike a refusal. */
class Hiccup extends Error {}
/**
 * Kiwi.com often answers "Something went wrong" at once to a search that works a
 * moment later. On 28 December 2026 it was three in four of them, and it let
 * through about one every two seconds however often it was asked. So what makes
 * a plan fast is needing few searches.
 */
const RETRY_AFTER_MS = [300, 400, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600];
/** Keeps a site that is down from holding up the whole plan. */
const STOP_RETRYING_MS = 10_000;
/** The longest that a search nobody is waiting for makes way for the others. */
const MAKE_WAY_MS = 5_000;
/** Answers that asking again will not change. */
const REFUSAL = /not supported|in the past|invalid|required|too many|limit/i;

/** Searches that a traveller is waiting for. */
let urgent = 0;
let noneUrgent: (() => void)[] = [];

/** `background` is for a search that nobody is waiting for. It lets the others go first. */
async function ask(request: Record<string, unknown>, background = false): Promise<Answer> {
  if (background) return askUntilAnswered(request, async () => {
    if (urgent) await Promise.race([new Promise<void>((go) => noneUrgent.push(go)), new Promise((resolve) => setTimeout(resolve, MAKE_WAY_MS))]);
  });
  urgent++;
  try {
    return await askUntilAnswered(request);
  } finally {
    if (!--urgent) {
      for (const go of noneUrgent) go();
      noneUrgent = [];
    }
  }
}

async function askUntilAnswered(request: Record<string, unknown>, makeWay?: () => Promise<void>): Promise<Answer> {
  await makeWay?.();
  const started = Date.now();
  for (const wait of RETRY_AFTER_MS) {
    try {
      return await askOnce(request);
    } catch (error) {
      if (!(error instanceof Hiccup) || Date.now() - started > STOP_RETRYING_MS) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
      await makeWay?.();
    }
  }
  return askOnce(request);
}

/** More searches than this at once make Kiwi.com fail more of them. */
const AT_ONCE = 4;
let asking = 0;
const waiting: (() => void)[] = [];

async function askOnce(request: Record<string, unknown>): Promise<Answer> {
  if (asking >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else asking++;
  try {
    return await send(request);
  } finally {
    // The place goes straight to the next in line.
    const next = waiting.shift();
    if (next) next();
    else asking--;
  }
}

async function send(request: Record<string, unknown>): Promise<Answer> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search-flight', arguments: request } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    // The code says why, such as ENOTFOUND when the computer is offline.
    const { name, cause } = error as Error & { cause?: { code?: string } };
    throw new Hiccup(`Kiwi.com could not be reached (${cause?.code ?? name}).`);
  }
  if (response.status >= 500) throw new Hiccup(`Kiwi.com answered ${response.status}.`);
  if (!response.ok) throw new Error(`Kiwi.com answered ${response.status}.`);
  // The reply is plain JSON or an event stream whose last data line holds it.
  const json = text.trimStart().startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data:')).at(-1)?.slice(5);
  let answer: z.ZodSafeParseResult<Answer> | undefined;
  try {
    answer = result.safeParse((JSON.parse(json ?? '') as { result?: { structuredContent?: unknown } }).result?.structuredContent);
  } catch {
    // Falls through to the error below.
  }
  if (!answer?.success) throw new Hiccup('Kiwi.com sent an answer this app does not understand.');
  const { error } = answer.data;
  if (error) throw new (REFUSAL.test(error) ? Error : Hiccup)(`Kiwi.com: ${error.slice(0, 200)}`);
  return answer.data;
}

function toOffer({ price, bookingUrl, baggage, outbound }: z.infer<typeof itinerary>, pairs: FlightQuery['pairs'], currency: string, seats: number, cabin?: Cabin): Offer | undefined {
  const { segments } = outbound;
  // Some results land at one airport of a city and leave from another, with no transfer included.
  if (segments.some((s, i) => i > 0 && s.from !== segments[i - 1]!.to)) return undefined;
  const [first, last] = [segments[0]!, segments.at(-1)!];
  const pair = pairs.find((p) => p.from.code === first.from && p.to.code === last.to);
  if (!pair) return undefined;
  const departAt = localToUtc(first.departureTime, pair.from.timeZone);
  const arriveAt = localToUtc(last.arrivalTime, pair.to.timeZone);
  if (!(minutesBetween(departAt, arriveAt) > 0)) return undefined;

  const airlines = segments.map((s) => airlineByCode(s.carrier) ?? s.carrierName);
  const numbers = segments.map((s) => (s.flightNumber.startsWith(s.carrier) ? `${s.carrier} ${s.flightNumber.slice(s.carrier.length)}` : s.flightNumber));
  const flights = segments.map((s, i): FlightLeg => {
    const next = segments[i + 1];
    const [departLocal, arriveLocal] = [s.departureTime.slice(0, 16), s.arrivalTime.slice(0, 16)];
    return {
      airline: airlines[i]!, number: numbers[i]!,
      ...recordedFacts({ airline: airlines[i]!, number: numbers[i]!, from: s.from, to: s.to, departLocal }),
      from: { code: s.from, name: airportByCode(s.from)?.name ?? s.fromName ?? s.from },
      to: { code: s.to, name: airportByCode(s.to)?.name ?? s.toName ?? s.to },
      departLocal, arriveLocal, durationMin: Math.round(s.durationSeconds / 60),
      // Both times are local to the same airport, so they can be compared as they stand.
      ...(next ? { layoverMin: minutesBetween(`${arriveLocal}Z`, `${next.departureTime.slice(0, 16)}Z`) } : {}),
    };
  });
  const bags = [
    baggage?.personalItem ? `${baggage.personalItem} small bag${baggage.personalItem > 1 ? 's' : ''}` : '',
    baggage?.cabinBag ? `${baggage.cabinBag} cabin bag${baggage.cabinBag > 1 ? 's' : ''}` : '',
    baggage?.checkedBag ? `${baggage.checkedBag} checked bag${baggage.checkedBag > 1 ? 's' : ''}` : '',
  ].filter(Boolean);
  const cabins = [...new Set(segments.map((s) => s.cabinClass).filter(Boolean))];

  const serviceKey = `flight:${numbers.join('+')}@${departAt}`;
  return {
    offerId: serviceKey, provider: 'Kiwi.com', mode: 'flight', serviceKey,
    serviceName: `${[...new Set(airlines)].join(' and ')} ${numbers.join(', ')}`,
    from: pair.from, to: pair.to, departAt, arriveAt,
    distanceKm: flownKm([...segments.map((s) => s.from), last.to]),
    fare: money(price, currency),
    quote: { kind: 'live', note: `Price on Kiwi.com at ${iso(Date.now()).slice(11, 16)} UTC.` },
    timing: { kind: 'live', note: 'From Kiwi.com, local to each airport.' },
    ...(bookingUrl && /^https:\/\/(www\.)?kiwi\.com\//.test(bookingUrl) ? { link: { url: bookingUrl, label: 'See this flight on Kiwi.com' } } : {}),
    flights, ...(cabin && cabin !== 'economy' ? { cabin } : {}),
    // Kiwi.com counts the bags of everyone together.
    bags: { cabin: Math.floor((baggage?.cabinBag ?? 0) / seats), checked: Math.floor((baggage?.checkedBag ?? 0) / seats) },
    facts: [
      { label: 'Cabin', value: cabins.join(', ') || 'Economy' },
      { label: 'Bags', value: bags.length ? `${bags.join(', ')}${seats > 1 ? ' in all' : ''}` : 'May cost extra' },
      ...(new Set(airlines).size > 1 ? [{ label: 'Different airlines', value: 'Ask if bags go straight through' }] : []),
    ],
  };
}
