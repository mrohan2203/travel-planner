/** Cities on the way where the traveller could stay a few nights, priced as two tickets with a gap between them. */
import type { Itinerary, Money, Offer, Place, Segment, Stopover, StopoverFlight, Stopovers } from '../../../shared/types.ts';
import { countryName, entryRules } from '../data/borders.ts';
import { airportByCode, airportPlace, cityOf, routesFrom, type Airport } from '../data/world.ts';
import type { FlightProvider } from '../providers/types.ts';
import { distanceKm } from '../util/geo.ts';
import { convert, sum } from '../util/money.ts';
import { localDate, localMinutes } from '../util/time.ts';
import { daysBetween, shift } from './weekPrices.ts';

const MOST_NIGHTS = 3;
/** Each city takes two or three searches, and the free source is asked gently. */
const MOST_CITIES = 3;
/** Going this way may be at most this much longer than flying straight there. */
const MOST_DETOUR = 1.2;
/** Closer than this to either end is not a place on the way. */
const APART_KM = 700;
const BUSY_AIRPORT = 60;

const flightIn = (segments: Segment[]) => segments.find((s) => s.mode === 'flight');

/** Where the flights on offer change planes comes first, because fares through there are known to exist. Then big airports close to the straight line. */
function hubsFor(itinerary: Itinerary): Airport[] {
  const outbound = itinerary.journeys[0]!;
  const flight = flightIn(outbound.segments);
  const [a, b] = [airportByCode(flight?.from.code ?? ''), airportByCode(flight?.to.code ?? '')];
  if (!a || !b) return [];
  const detour = (h: Airport) => (distanceKm(a, h) + distanceKm(h, b)) / distanceKm(a, b);
  const fits = (h: Airport | undefined): h is Airport => h !== undefined && distanceKm(a, h) >= APART_KM && distanceKm(h, b) >= APART_KM && cityOf(h) !== undefined;
  const changes = (outbound.flightOptions ?? [outbound]).flatMap(({ segments }) => (flightIn(segments)?.flights ?? []).slice(0, -1).map((leg) => airportByCode(leg.to.code))).filter(fits);
  const onTheWay = Object.keys(routesFrom(a.code)).map(airportByCode).filter(fits)
    .filter((h) => routesFrom(h.code)[b.code] && detour(h) <= MOST_DETOUR && Object.keys(routesFrom(h.code)).length >= BUSY_AIRPORT)
    .sort((x, y) => Object.keys(routesFrom(y.code)).length - Object.keys(routesFrom(x.code)).length);
  const found = new Map<string, Airport>();
  for (const hub of [...changes, ...onTheWay]) {
    const { name } = cityOf(hub)!;
    if (!found.has(name) && found.size < MOST_CITIES) found.set(name, hub);
  }
  return [...found.values()];
}

/** False without a source that knows the cheapest flight of a day, or with nothing on the way. A trip with a set arrival time has no days to spare. */
export const canStopOver = (itinerary: Itinerary, flights: FlightProvider): boolean =>
  flights.cheapestByDay !== undefined && !itinerary.request.arriveBy && itinerary.request.tripType !== 'multi-city' && hubsFor(itinerary).length > 0;

export async function stopovers(itinerary: Itinerary, flights: FlightProvider): Promise<Stopovers | undefined> {
  if (!canStopOver(itinerary, flights)) return undefined;
  const { request: { bags, travellers, cabin, currency, returnDate }, rates } = itinerary;
  const flight = flightIn(itinerary.journeys[0]!.segments)!;
  const people = { ...(bags ? { bags } : {}), ...(travellers ? { travellers } : {}), ...(cabin ? { cabin } : {}) };
  const inCurrency = (offer: Offer): Money => convert(offer.fare, currency, rates);
  const short = (offer: Offer): StopoverFlight => ({
    serviceName: offer.serviceName, from: offer.from, to: offer.to, departAt: offer.departAt, arriveAt: offer.arriveAt, fare: inCurrency(offer),
    ...(offer.link ? { link: offer.link } : {}),
  });
  const day = localDate(flight.departAt, flight.from.timeZone);
  // As early as the plan on screen can be at the airport, or as early as its flight.
  const notBefore = Math.min(localMinutes(flight.departAt, flight.from.timeZone), ...(itinerary.journeys[0]!.flightOptions ?? []).flatMap((o) => {
    const f = flightIn(o.segments);
    return f && f.from.code === flight.from.code && localDate(f.departAt, f.from.timeZone) === day ? [localMinutes(f.departAt, f.from.timeZone)] : [];
  }));

  const check = async (airport: Airport): Promise<Stopover | undefined> => {
    const hub: Place = airportPlace(airport);
    const first = (await flights.cheapestByDay!({ pairs: [{ from: flight.from, to: hub }], dates: [day], notBefore, ...people }))[day];
    if (!first) return undefined;
    const lands = localDate(first.arriveAt, hub.timeZone);
    const dates = Array.from({ length: MOST_NIGHTS }, (_, i) => shift(lands, i + 1));
    const onward = await flights.cheapestByDay!({ pairs: [{ from: hub, to: flight.to }], dates, notBefore: 0, ...people });
    const stays = dates.flatMap((date) => {
      const next = onward[date];
      // On a round trip there has to be a day left at the far end.
      if (!next || (returnDate && localDate(next.arriveAt, next.to.timeZone) >= returnDate)) return [];
      return [{ nights: daysBetween(lands, date), onward: short(next), total: sum([inCurrency(first), inCurrency(next)], currency) }];
    });
    if (!stays.length) return undefined;
    return {
      city: cityOf(airport)!.name, country: countryName(airport.countryCode), hub, first: short(first), stays,
      ...(airport.countryCode === flight.from.countryCode ? {} : { entry: entryRules(airport.countryCode) }),
    };
  };
  const hubs = hubsFor(itinerary);
  const found = await Promise.allSettled(hubs.map(check));
  // The source fails more when it is busy, so the cities it missed are asked for once more, one at a time.
  for (const [i, hub] of hubs.entries()) if (found[i]!.status === 'rejected') [found[i]] = await Promise.allSettled([check(hub)]) as [typeof found[number]];
  return {
    source: flights.name,
    ...(flight.quote.kind === 'live' ? { now: flight.fareInDisplayCurrency } : {}),
    stops: found.flatMap((f) => (f.status === 'fulfilled' && f.value ? [f.value] : [])),
    unchecked: hubs.flatMap((hub, i) => (found[i]!.status === 'rejected' ? [cityOf(hub)!.name] : [])),
  };
}
