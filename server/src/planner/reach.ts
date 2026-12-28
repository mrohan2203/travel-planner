/**
 * Finds everywhere a traveller can be by a set time on a set budget, from their door.
 *
 * It uses the bundled routes and usual flight times with estimated fares, because no
 * free source can price hundreds of places at once. Choosing one plans it with live fares.
 */
import type { Money, Place, Reach, Reached } from '../../../shared/types.ts';
import { sellTogether } from '../data/alliances.ts';
import { borderClosed, countryName } from '../data/borders.ts';
import { RAIL_NETWORKS } from '../data/stations.ts';
import { airlineName, airportByCode, airportPlace, airportsNear, CITIES, CITY_AIRPORT_KM, cityOf, routesFrom, scheduledFlights, timeZoneAt, type Airport } from '../data/world.ts';
import { typicalFareUsd } from '../providers/mock/fareModel.ts';
import { seeded } from '../providers/mock/support.ts';
import type { Providers } from '../providers/types.ts';
import type { ModeThresholds, TimingBuffers } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';
import { convert, money } from '../util/money.ts';
import { iso, MINUTE, ms } from '../util/time.ts';
import { arrivalMinutes, checkInMinutes, LegPlanner } from './legs.ts';
import { offsetMinutes } from '../../../shared/sky.ts';

interface Wanted {
  departAt: string;
  /** The clock at the destination, such as "2027-01-01T19:00". */
  by: string;
  budget: Money;
  now: number;
}

const DAY_MIN = 1440;
/** The same allowances as in the flight provider. */
const CHANGE = { domestic: 60, abroad: 90, separate: 150 };
/** A way round longer than this is not one that people would take. */
const DETOUR = { times: 1.6, plusKm: 400 };
/** Trains go this far beyond the straight line. */
const TRACK_FACTOR = 1.2;
const TRAINS = { first: 6 * 60, last: 21 * 60 };
const NEARBY_KM = 60;
const USD_PER_HOUR = 8;

interface Flight { airline: string; departs: number; arrives: number; usual: boolean }

/** The first flight on a route after a time, as minutes since 1970. Undefined when there is none within a day and a half. */
function nextFlight(from: string, to: string, after: number, offset: number, fits: (airline: string) => boolean = () => true): Flight | undefined {
  const [minutes, airlines] = routesFrom(from)[to]!;
  const local = after + offset;
  const today = Math.floor(local / DAY_MIN);
  const recorded = scheduledFlights(from, to, iso(after * MINUTE)).filter((f) => fits(f.airline));
  let best: Flight | undefined;
  const consider = (airline: string, day: number, minute: number, takes: number, usual: boolean) => {
    const departs = (today + day) * DAY_MIN + minute - offset;
    if (departs < after || (best && departs + takes >= best.arrives)) return;
    best = { airline, departs, arrives: departs + takes, usual };
  };
  for (let day = 0; day < 2; day++) {
    // 1 January 1970 was a Thursday, and bit 0 is Monday.
    const weekday = (today + day + 3) % 7;
    for (const f of recorded) if (f.days & (1 << weekday)) consider(f.airline, day, f.departs, f.minutes, true);
    if (recorded.length) continue;
    const perDay = minutes < 150 ? 5 : minutes < 300 ? 4 : 1;
    const slot = (15.5 * 60) / perDay;
    for (const airline of airlines.map(airlineName)) {
      if (!fits(airline)) continue;
      for (let i = 0; i < perDay; i++) consider(airline, day, 390 + Math.floor((i * slot + seeded(`${airline}${from}${to}${i}`) * slot * 0.9) / 5) * 5, minutes, false);
    }
  }
  return best;
}

export async function reach(origin: Place, { departAt, by, budget, now }: Wanted, { providers, thresholds, buffers, rates }: {
  providers: Providers; thresholds: ModeThresholds; buffers: TimingBuffers; rates: Record<string, number>;
}): Promise<Reach> {
  const legs = new LegPlanner({ providers, thresholds, buffers, rates, avoid: new Set(), backups: false });
  const inUsd = (m: Money) => convert(m, 'USD', rates).amountMinor / 100;
  const most = inUsd(budget);
  const start = ms(departAt) / MINUTE;
  const daysAhead = Math.floor((ms(departAt) - now) / (DAY_MIN * MINUTE));
  const offsets = new Map<string, number>();
  const offsetAt = (code: string, zone: () => string) => offsets.get(code) ?? offsets.set(code, offsetMinutes(ms(departAt), zone())).get(code)!;
  const offsetOf = (a: Airport) => offsetAt(a.code, () => timeZoneAt(a));
  const byMinutes = Date.parse(`${by}Z`) / MINUTE;

  /** Of two ways to one place, a cheaper one wins unless it takes much longer. */
  const weigh = (usd: number, arrive: number) => usd + ((arrive - start) / 60) * USD_PER_HOUR;
  const found = new Map<string, Reached & { usd: number }>();
  const add = (city: string, hub: Reached['hub'], timeZone: string, offset: number, arrive: number, usd: number, extra: Pick<Reached, 'mode' | 'via' | 'usualTimes'>) => {
    if (usd > most || arrive + offset > byMinutes) return;
    const key = `${city},${hub.countryCode}`;
    const old = found.get(key);
    if (old && weigh(old.usd, ms(old.arriveAt) / MINUTE) <= weigh(usd, arrive)) return;
    found.set(key, { city, country: countryName(hub.countryCode), hub, arriveAt: iso(arrive * MINUTE), timeZone, minutes: Math.round(arrive - start), cost: convert(money(usd, 'USD'), budget.currency, rates), ...extra, usd });
  };

  /** The ride from the door, by the plan's own rules. */
  const rideTo = async (hub: Place): Promise<{ at: number; usd: number } | undefined> => {
    if (origin.kind === 'city' || hub.code === origin.code) return { at: start, usd: 0 };
    const leg = await legs.plan(origin, hub, { departAfter: departAt }, 'connector');
    if ('failed' in leg) return undefined;
    const last = leg.segments.at(-1);
    return { at: last ? ms(last.offer.arriveAt) / MINUTE : start, usd: leg.segments.reduce((total, s) => total + inUsd(s.offer.fare), 0) };
  };

  const near = origin.kind === 'airport' ? [airportByCode(origin.code!)!]
    : airportsNear(origin, origin.kind === 'city' ? CITY_AIRPORT_KM : thresholds.airportSearchKm, thresholds.airportCandidates, (a) => !borderClosed(origin.countryCode, a.countryCode));
  const hubs: string[] = [];
  for (const home of near) {
    const ride = await rideTo(airportPlace(home));
    if (!ride || ride.usd >= most) continue;
    hubs.push(home.code);
    const homePlace = airportPlace(home);
    const nameOf = (a: Airport) => cityOf(a)?.name ?? a.city;
    const fare = (km: number, to: Airport, airline: string, stops: number) => typicalFareUsd({ km, fromCountry: home.countryCode, toCountry: to.countryCode, airline, stops, daysAhead });
    const arrive = (to: Airport, flight: Flight, km: number, first: Flight, via?: Airport) => {
      const usd = ride.usd + fare(km, to, first.airline, via ? 1 : 0);
      const place = airportPlace(to);
      add(nameOf(to), { label: to.name, lat: to.lat, lon: to.lon, countryCode: to.countryCode, code: to.code }, place.timeZone, offsetOf(to), flight.arrives + arrivalMinutes(via ? airportPlace(via) : homePlace, place, buffers), usd,
        { mode: 'flight', usualTimes: first.usual && flight.usual, ...(via ? { via: nameOf(via) } : {}) });
    };
    for (const code of Object.keys(routesFrom(home.code))) {
      const stop = airportByCode(code);
      if (!stop) continue;
      const first = nextFlight(home.code, code, ride.at + checkInMinutes(homePlace, airportPlace(stop), buffers), offsetOf(home));
      if (!first) continue;
      const km = distanceKm(home, stop);
      if (distanceKm(origin, stop) > NEARBY_KM) arrive(stop, first, km, first);
      // Flying on costs more, and no clock on the way is more than 14 hours ahead.
      if (ride.usd + fare(km, stop, first.airline, 1) > most || first.arrives - 14 * 60 > byMinutes) continue;
      for (const next of Object.keys(routesFrom(code))) {
        const to = airportByCode(next);
        if (!to || next === home.code || routesFrom(home.code)[next]) continue;
        const direct = distanceKm(home, to);
        const flown = km + distanceKm(stop, to);
        if (distanceKm(origin, to) <= NEARBY_KM || flown > direct * DETOUR.times + DETOUR.plusKm) continue;
        if (ride.usd + fare(flown, to, first.airline, 1) * 0.9 > most) continue;
        const abroad = new Set([home.countryCode, stop.countryCode, to.countryCode]).size > 1;
        const onward = nextFlight(code, next, first.arrives + (abroad ? CHANGE.abroad : CHANGE.domestic), offsetOf(stop), (airline) => sellTogether(first.airline, airline));
        if (onward) arrive(to, onward, flown, first, stop);
      }
    }
  }

  for (const network of RAIL_NETWORKS) {
    const [code, label, countryCode, lat, lon] = network.stations.reduce((a, b) => (distanceKm(origin, { lat: b[3], lon: b[4] }) < distanceKm(origin, { lat: a[3], lon: a[4] }) ? b : a));
    const station: Place = { label, lat, lon, countryCode, timeZone: timeZoneAt({ lat, lon }), kind: 'station', code };
    if (distanceKm(origin, station) > (origin.kind === 'address' ? thresholds.stationSearchKm : CITY_AIRPORT_KM)) continue;
    const ride = await rideTo(station);
    if (!ride) continue;
    if (!hubs.includes(label)) hubs.push(label);
    const home = offsetAt(label, () => station.timeZone);
    for (const [toCode, toLabel, toCountry, toLat, toLon] of network.stations) {
      const at = { lat: toLat, lon: toLon };
      const km = distanceKm(station, at);
      if (toCode === code || km < thresholds.trainMinKm || km > thresholds.trainLimitKm) continue;
      const ready = ride.at + buffers.stationBoardingMin + home;
      const minute = ready % DAY_MIN;
      // One an hour through the day, as in the train provider.
      const leaves = minute > TRAINS.last ? ready - minute + DAY_MIN + TRAINS.first : Math.max(ready + 30, ready - minute + TRAINS.first);
      const minutes = Math.round(((km * TRACK_FACTOR) / network.speedKmh) * 60) + 5;
      const zone = timeZoneAt(at);
      const city = CITIES.filter((c) => c.countryCode === toCountry && distanceKm(c, at) < 25).reduce<{ name: string; population: number } | undefined>((a, c) => (!a || c.population > a.population ? c : a), undefined)?.name ?? toLabel;
      add(city, { label: toLabel, lat: toLat, lon: toLon, countryCode: toCountry }, zone, offsetAt(`${toCode},${toLabel}`, () => zone),
        leaves - home + minutes + buffers.stationExitMin, ride.usd + Math.max(8, km * TRACK_FACTOR * network.usdPerKm), { mode: 'train', usualTimes: false });
    }
  }
  return {
    from: { label: origin.label, lat: origin.lat, lon: origin.lon }, departAt, hubs,
    places: [...found.values()].map(({ usd: _usd, ...place }) => place).sort((a, b) => ms(a.arriveAt) - ms(b.arriveAt)),
  };
}
