import type { Cabin, FlightLeg, Offer, Place, Quote, Timing } from '../../../../shared/types.ts';
import { CABINS } from '../../../../shared/trip.ts';
import { ONE_ADULT, partyText, peopleIn, seatsOf } from '../../../../shared/party.ts';
import { PARTNER_GROUPS, sellTogether } from '../../data/alliances.ts';
import { airlineName, airportByCode, allRoutes, routesFrom, scheduledFlights, seasonOf, timeZoneAt, type ScheduledFlight } from '../../data/world.ts';
import { distanceKm } from '../../util/geo.ts';
import { atLocal, iso, localClock, localDate, MINUTE, ms } from '../../util/time.ts';
import type { FlightProvider } from '../types.ts';
import { typicalFareUsd } from './fareModel.ts';
import { localFare, MockBookable, seeded } from './support.ts';

/** Airports in order, and the airline on each hop. */
export interface Routing {
  stops: string[];
  airlines: string[];
  /** The airlines do not sell each other's flights, so each needs its own ticket. */
  separateTickets?: boolean;
  /** Flies much further than the trip itself. Offered only when nothing better reaches the place. */
  detour?: boolean;
}

const CHANGE_MIN = 100;
/** Two airlines on one trip is a worse connection, so it has to save this much time. */
const CHANGE_AIRLINE_MIN = 240;
const MAX_ROUTINGS = 5;
/** A route longer than this many times the trip, plus some km, is a detour. */
const DETOUR = { times: 2, plusKm: 500 };
/** With fewer direct departures than this to choose from, trips with a change are looked at too. */
const ENOUGH_DIRECT = 3;

let arrivals: Map<string, string[]> | undefined;
/** Airports with a non-stop flight to this one. */
function originsOf(code: string): string[] {
  if (!arrivals) {
    arrivals = new Map();
    for (const [from, destinations] of Object.entries(allRoutes())) {
      for (const to of Object.keys(destinations)) arrivals.set(to, [...(arrivals.get(to) ?? []), from]);
    }
  }
  return arrivals.get(code) ?? [];
}

/** One airline for each hop, all from one partner group, changing airline as rarely as possible. */
function partnersFor(hops: string[][]): string[][] {
  return PARTNER_GROUPS.flatMap((group) => {
    const chosen: string[] = [];
    for (const airlines of hops) {
      const members = airlines.filter((name) => group.has(name));
      if (!members.length) return [];
      chosen.push(members.find((name) => name === chosen.at(-1)) ?? members[0]!);
    }
    return [chosen];
  });
}

/**
 * Real routes between two airports: non-stop if any airline flies it, else with
 * one change, else two. Changes are within one airline or between partners.
 * Unrelated airlines are joined only when nothing else reaches the place, and
 * long detours are the last resort. `change` leaves the non-stop flights out.
 */
export function findRoutings(a: string, b: string, change = false): Routing[] {
  const direct = routesFrom(a)[b];
  if (direct && !change) return direct[1].map((i) => ({ stops: [a, b], airlines: [airlineName(i)] }));

  const tripKm = airportByCode(a) && airportByCode(b) ? distanceKm(airportByCode(a)!, airportByCode(b)!) : Infinity;

  let found: (Routing & { cost: number })[] = [];
  const unrelated: typeof found = [];
  const detours: typeof found = [];
  const consider = (stops: string[]) => {
    if (!stops.every(airportByCode)) return;
    const hops = stops.slice(1).map((to, i) => routesFrom(stops[i]!)[to]!);
    const detour = flownKm(stops) > tripKm * DETOUR.times + DETOUR.plusKm;
    const joined = detour ? detours : found;
    const minutes = hops.reduce((total, [min]) => total + min, 0) + (hops.length - 1) * CHANGE_MIN;
    const shared = hops[0]![1].filter((i) => hops.every(([, list]) => list.includes(i)));
    for (const i of shared) joined.push({ stops, airlines: hops.map(() => airlineName(i)), cost: minutes, ...(detour ? { detour } : {}) });
    if (shared.length) return;
    const partners = partnersFor(hops.map(([, list]) => list.map(airlineName)));
    for (const airlines of partners) joined.push({ stops, airlines, cost: minutes + CHANGE_AIRLINE_MIN, ...(detour ? { detour } : {}) });
    if (!partners.length && !detour) unrelated.push({ stops, airlines: hops.map(([, list]) => airlineName(list[0]!)), separateTickets: true, cost: minutes });
  };

  const last = new Set(originsOf(b));
  const first = Object.keys(routesFrom(a));
  for (const h of first) if (last.has(h)) consider([a, h, b]);
  if (!found.length && !direct) {
    for (const h of first) for (const g of Object.keys(routesFrom(h))) if (g !== a && last.has(g)) consider([a, h, g, b]);
  }
  if (!found.length && !direct) found = unrelated.length ? unrelated : detours;
  // The quickest routing for each airline.
  const best = new Map<string, Routing>();
  for (const { cost: _cost, ...routing } of found.sort((x, y) => x.cost - y.cost)) {
    const key = routing.airlines.join();
    if (!best.has(key)) best.set(key, routing);
    if (best.size === MAX_ROUTINGS) break;
  }
  return [...best.values()];
}

const flownKm = (stops: string[]) => stops.slice(1).reduce((total, to, i) => total + distanceKm(airportByCode(stops[i]!)!, airportByCode(to)!), 0);

interface Hop {
  airline: string;
  /** Set when the flight is in the recorded timetable. */
  recorded?: { number?: string; aircraft: string[] };
  from: string;
  to: string;
  departs: number;
  arrives: number;
}

const zoneOf = (code: string) => timeZoneAt(airportByCode(code)!);
const countryOf = (code: string) => airportByCode(code)!.countryCode;

/** An airline's flights on one route: the recorded ones, or assumed times when none were recorded. */
function hopsFrom(airline: string, from: string, to: string, after: number, untilHours: number): Hop[] {
  const recorded = scheduledFlights(from, to, iso(after)).filter((f) => f.airline === airline);
  return recorded.length ? recordedHops(recorded, from, to, after, untilHours) : assumedHops(airline, from, to, after, untilHours);
}

function recordedHops(flights: ScheduledFlight[], from: string, to: string, after: number, untilHours: number): Hop[] {
  const zone = zoneOf(from);
  const hops: Hop[] = [];
  for (let day = 0; day * 24 <= untilHours + 24; day++) {
    const date = localDate(iso(after + day * 1440 * MINUTE), zone);
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    for (const f of flights) {
      if (!(f.days & (1 << weekday))) continue;
      const departs = ms(atLocal(date, clock(f.departs), zone));
      if (departs < after || departs > after + untilHours * 60 * MINUTE) continue;
      hops.push({ airline: f.airline, recorded: { number: f.number, aircraft: f.aircraft }, from, to, departs, arrives: departs + f.minutes * MINUTE });
    }
  }
  return hops.sort((x, y) => x.departs - y.departs);
}

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Fixed for each airline and route, so a search repeats. The flight time is the real one. */
function assumedHops(airline: string, from: string, to: string, after: number, untilHours: number): Hop[] {
  const flightMin = routesFrom(from)[to]![0];
  const perDay = flightMin < 150 ? 5 : flightMin < 300 ? 4 : 1;
  const zone = zoneOf(from);
  const hops: Hop[] = [];
  for (let day = 0; day * 24 <= untilHours + 24; day++) {
    const date = localDate(iso(after + day * 1440 * MINUTE), zone);
    for (let i = 0; i < perDay; i++) {
      const slot = (15.5 * 60) / perDay;
      const minute = 390 + Math.floor((i * slot + seeded(`${airline}${from}${to}${i}`) * slot * 0.9) / 5) * 5;
      const departs = ms(atLocal(date, clock(minute), zone));
      if (departs < after || departs > after + untilHours * 60 * MINUTE) continue;
      hops.push({ airline, from, to, departs, arrives: departs + flightMin * MINUTE });
    }
  }
  return hops.sort((x, y) => x.departs - y.departs);
}

const DOMESTIC_CONNECTION_MIN = 60;
const INTERNATIONAL_CONNECTION_MIN = 90;
/** Bags are collected and dropped off again between airlines that do not sell each other's flights. */
const SEPARATE_CONNECTION_MIN = 150;

function connect(first: Hop, { stops, airlines }: Routing): Hop[] | undefined {
  const hops = [first];
  for (let i = 1; i < stops.length - 1; i++) {
    const previous = hops.at(-1)!;
    const [from, to] = [stops[i]!, stops[i + 1]!];
    const domestic = new Set([previous.from, from, to].map(countryOf)).size === 1;
    const wait = !sellTogether(previous.airline, airlines[i]!) ? SEPARATE_CONNECTION_MIN : domestic ? DOMESTIC_CONNECTION_MIN : INTERNATIONAL_CONNECTION_MIN;
    const ready = previous.arrives + wait * MINUTE;
    const next = hopsFrom(airlines[i]!, from, to, ready, 26)[0];
    if (!next) return undefined;
    hops.push(next);
  }
  return hops;
}

const QUOTE: Quote = { kind: 'estimate', note: 'Typical price for the distance, airline and date.' };

const RECORDED_IN = { winter: 'January to March 2026', summer: 'July to September 2026' };

function timingOf(hops: Hop[]): Timing {
  if (hops.every((h) => h.recorded)) {
    return { kind: 'recorded', note: `Usual times in ${RECORDED_IN[seasonOf(iso(hops[0]!.departs))]}, from aircraft tracks. They may have changed.` };
  }
  return { kind: 'assumed', note: 'Real route, but the timetable is not known.' };
}

const nameOf = (hop: Hop) => (hop.recorded?.number ? `${hop.airline} ${hop.recorded.number}` : hop.airline);

/** What an infant on a lap adds, as a share of an adult fare. A rough guide, because airlines differ. */
const INFANT_SHARE = 0.1;

/** How many economy fares a seat further forward costs, as a rough guide. Airlines differ a lot. */
const CABIN_TIMES: Record<Cabin, number> = { economy: 1, premium: 1.8, business: 3.8, first: 6 };

/** Real airlines, routes and flight times, usual departure times where they were recorded, and estimated fares. */
export class EstimatedFlightProvider extends MockBookable implements FlightProvider {
  readonly name = 'Estimated flights';
  readonly live = false;
  protected readonly prefix = 'FLT';

  async search({ pairs, departAfter, travellers = ONE_ADULT, cabin = 'economy' }: Parameters<FlightProvider['search']>[0]): Promise<Offer[]> {
    const offersFor = (from: Place, to: Place, routing: Routing): Offer[] => (routing.stops.every(airportByCode)
      ? hopsFrom(routing.airlines[0]!, routing.stops[0]!, routing.stops[1]!, ms(departAfter), 36).flatMap((first) => {
        const hops = connect(first, routing);
        return hops ? [this.toOffer(from, to, hops, routing.separateTickets)] : [];
      }) : []);
    const found = pairs.flatMap(({ from, to }) => {
      const routings = findRoutings(from.code!, to.code!);
      const offers = routings.map((routing) => ({ routing, offers: offersFor(from, to, routing) }));
      // Some direct flights run once a week, so the days between need a change of plane.
      const direct = routings[0]?.stops.length === 2;
      if (direct && offers.reduce((n, o) => n + o.offers.length, 0) < ENOUGH_DIRECT) {
        offers.push(...findRoutings(from.code!, to.code!, true).map((routing) => ({ routing, offers: offersFor(from, to, routing) })));
      }
      return offers;
    }).filter((f) => f.offers.length > 0);
    // Separate tickets and detours are the last resort, so another airport nearby comes first.
    const usual = found.filter(({ routing }) => !routing.separateTickets && !routing.detour);
    const offers = (usual.length ? usual : found).flatMap((f) => f.offers);
    if (peopleIn(travellers) > 1) {
      const [seats, note] = [seatsOf(travellers) + travellers.infants * INFANT_SHARE, `For ${partyText(travellers)}.`];
      for (const offer of offers) {
        offer.fare = { ...offer.fare, amountMinor: Math.round(offer.fare.amountMinor * seats) };
        offer.quote = { ...offer.quote, note: `${offer.quote.note} ${note}` };
      }
    }
    if (cabin !== 'economy') {
      for (const offer of offers) {
        offer.cabin = cabin;
        offer.fare = { ...offer.fare, amountMinor: Math.round(offer.fare.amountMinor * CABIN_TIMES[cabin]) };
        offer.quote = { ...offer.quote, note: `${offer.quote.note} ${CABINS[cabin]} is a rough guess, and this flight may not have it.` };
        offer.facts = offer.facts!.map((f) => (f.label === 'Cabin' ? { ...f, value: CABINS[cabin] } : f));
      }
    }
    return offers.sort((x, y) => ms(x.arriveAt) - ms(y.arriveAt));
  }

  private toOffer(from: Place, to: Place, hops: Hop[], separateTickets = false): Offer {
    const [first, last] = [hops[0]!, hops.at(-1)!];
    const serviceKey = `flight:${hops.map((h) => `${nameOf(h)}:${h.from}-${h.to}`).join('+')}@${iso(first.departs)}`;
    const flown = flownKm([first.from, ...hops.map((h) => h.to)]);
    const usd = typicalFareUsd({
      // A long way round costs more than the distance between the two ends suggests.
      km: Math.max(distanceKm(from, to), flown * 0.6), fromCountry: from.countryCode, toCountry: to.countryCode, airline: first.airline,
      stops: hops.length - 1, daysAhead: (first.departs - Date.now()) / (1440 * MINUTE),
    });
    const flights = hops.map((hop, i): FlightLeg => ({
      airline: hop.airline,
      ...(hop.recorded?.number ? { number: hop.recorded.number } : {}),
      ...(hop.recorded?.aircraft.length ? { aircraft: { names: hop.recorded.aircraft, basis: 'usual' } } : {}),
      from: { code: hop.from, name: airportByCode(hop.from)!.name },
      to: { code: hop.to, name: airportByCode(hop.to)!.name },
      departLocal: localClock(iso(hop.departs), zoneOf(hop.from)),
      arriveLocal: localClock(iso(hop.arrives), zoneOf(hop.to)),
      durationMin: (hop.arrives - hop.departs) / MINUTE,
      ...(hops[i + 1] ? { layoverMin: (hops[i + 1]!.departs - hop.arrives) / MINUTE } : {}),
    }));
    return {
      offerId: serviceKey, provider: this.name, mode: 'flight', serviceKey,
      serviceName: `${[...new Set(hops.map((h) => h.airline))].join(' and ')} ${hops.map((h) => h.recorded?.number).filter(Boolean).join(', ')}`.trim(),
      from, to, departAt: iso(first.departs), arriveAt: iso(last.arrives),
      distanceKm: flown,
      fare: localFare(Math.round(usd), from.countryCode), quote: QUOTE, timing: timingOf(hops), flights,
      facts: [
        { label: 'Cabin', value: 'Economy' },
        { label: 'Bags', value: 'Check with the airline' },
        ...(separateTickets ? [{ label: 'Tickets', value: 'One per airline. Collect your bags at each change' }] : []),
      ],
    };
  }
}
