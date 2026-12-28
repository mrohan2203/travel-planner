/** Read-only lookups over the bundled reference data. */
import { readFileSync } from 'node:fs';
import tzLookup from '@photostructure/tz-lookup';
import type { Place } from '../../../shared/types.ts';
import { distanceKm, type Point } from '../util/geo.ts';
import { roadDistanceKm } from './roads.ts';

const load = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as T;

export interface City extends Point {
  name: string;
  countryCode: string;
  population: number;
}

export interface Airport extends Point {
  code: string;
  name: string;
  city: string;
  countryCode: string;
  size: 'large' | 'medium' | 'small';
}

const SIZES = { l: 'large', m: 'medium', s: 'small' } as const;

export const CITIES: City[] = load<[string, string, number, number, number][]>('./cities.json').map(
  ([name, countryCode, lat, lon, population]) => ({ name, countryCode, lat, lon, population }),
);

export const AIRPORTS: Airport[] = load<[string, string, string, string, number, number, 'l' | 'm' | 's'][]>(
  './airports.json',
).map(([code, name, city, countryCode, lat, lon, size]) => ({ code, name, city, countryCode, lat, lon, size: SIZES[size] }));

const AIRPORT_BY_CODE = new Map(AIRPORTS.map((a) => [a.code, a]));
export const airportByCode = (code: string): Airport | undefined => AIRPORT_BY_CODE.get(code);

type PlaceRow = [name: string, region: number, countryCode: string, lat: number, lon: number, population: number];
/** Every town of 5,000 people or more, for address suggestions and to tell where cabs and buses run. */
export const PLACES = load<{ regions: string[]; places: PlaceRow[] }>('./places.json');
const BIG_TOWN = 100_000;
/** CITIES counts whole urban areas but leaves out many places. These fill the gaps. */
export const TRANSIT_CITIES: City[] = [
  ...CITIES.filter((c) => c.population >= BIG_TOWN),
  ...PLACES.places.filter((p) => p[5] >= BIG_TOWN).map(([name, , countryCode, lat, lon, population]) => ({ name, countryCode, lat, lon, population })),
];

/** True when there is a town of this many people within this distance. */
export function townWithin(p: Point, km: number, population = 5_000): boolean {
  const degrees = km / 111;
  return PLACES.places.some(([, , , lat, lon, people]) => people >= population && Math.abs(lat - p.lat) <= degrees && distanceKm(p, { lat, lon }) <= km);
}

const ROUTES = load<{ airlines: string[]; airlineCodes: Record<string, number>; routes: Record<string, Record<string, [minutes: number, airlines: number[]]>> }>('./routes.json');

/** No airliner averages more than this, and a slower one than the second figure is a mistake in the source on any longer route. */
const [MAX_KMH, MIN_KMH, SLOW_CHECK_KM] = [1100, 60, 150];
// The source mixes up a few airports. Benin City comes out as Bastia, 4,000 km away in an hour.
for (const [from, destinations] of Object.entries(ROUTES.routes)) {
  const a = airportByCode(from);
  for (const [to, [minutes]] of Object.entries(destinations)) {
    const b = airportByCode(to);
    if (!a || !b) continue;
    const km = distanceKm(a, b);
    const kmh = km / (minutes / 60);
    if (from === to || kmh > MAX_KMH || (km > SLOW_CHECK_KM && kmh < MIN_KMH)) delete destinations[to];
  }
}

/** Non-stop destinations from an airport: flight time in minutes, and indexes for airlineName(). */
export const routesFrom = (code: string) => ROUTES.routes[code] ?? {};
export const allRoutes = () => ROUTES.routes;
export const airlineName = (index: number): string => ROUTES.airlines[index]!;

/** The name this app uses for an airline's two-letter code. */
export const airlineByCode = (code: string): string | undefined => ROUTES.airlines[ROUTES.airlineCodes[code] ?? -1];
export const codeOfAirline = (name: string): string | undefined => Object.keys(ROUTES.airlineCodes).find((code) => airlineByCode(code) === name);
export const sellersOn = (from: string, to: string): string[] => (routesFrom(from)[to]?.[1] ?? []).map(airlineName);

export interface ScheduledFlight {
  airline: string;
  /** Such as "BA 178". Missing when the aircraft used a callsign that is not its flight number. */
  number?: string;
  /** Minutes after local midnight. */
  departs: number;
  /** Gate to gate. */
  minutes: number;
  /** Bit 0 is Monday. */
  days: number;
  /** The type that usually flew it, or two when it alternated. Empty when unknown. */
  aircraft: string[];
}

export type Season = 'winter' | 'summer';
type Timetable = Record<string, Record<string, [airline: number, number: string, departs: number, minutes: number, days: number, aircraft: number[]][]>>;
const AIRCRAFT = load<string[]>('./aircraft.json');
const timetables: Partial<Record<Season, Timetable>> = {};
const CODES = new Map(Object.entries(ROUTES.airlineCodes).map(([code, index]) => [index, code]));

/** Airlines change timetables on the last Sundays of March and October. */
export function seasonOf(isoTime: string): Season {
  const time = Date.parse(isoTime);
  const year = new Date(time).getUTCFullYear();
  const lastSunday = (month: number) => {
    const end = new Date(Date.UTC(year, month + 1, 0));
    return end.getTime() - end.getUTCDay() * 86_400_000;
  };
  return time >= lastSunday(2) && time < lastSunday(9) ? 'summer' : 'winter';
}

/** Flights recorded on a route in the same season, whatever the weekday. */
export function scheduledFlights(from: string, to: string, isoTime: string): ScheduledFlight[] {
  const season = seasonOf(isoTime);
  const timetable = (timetables[season] ??= load<Timetable>(`./timetable-${season}.json`));
  return (timetable[from]?.[to] ?? []).map(([airline, number, departs, minutes, days, aircraft]) => ({
    airline: airlineName(airline), departs, minutes, days, aircraft: aircraft.map((i) => AIRCRAFT[i]!), ...(number ? { number: `${CODES.get(airline)} ${number}` } : {}),
  }));
}

export const timeZoneAt = (p: Point): string => tzLookup(p.lat, p.lon);

/** The nearest town of 5,000 people or more, however far. */
export function nearestCity(p: Point): { city: City; km: number } {
  let best = PLACES.places[0]!;
  let km = Infinity;
  for (const place of PLACES.places) {
    const away = distanceKm(p, { lat: place[3], lon: place[4] });
    if (away < km) [best, km] = [place, away];
  }
  const [name, , countryCode, lat, lon, population] = best;
  return { city: { name, countryCode, lat, lon, population }, km };
}

/** An airport within this distance counts as the city's own. Narita is 60 km from Tokyo. */
export const CITY_AIRPORT_KM = 70;

/** The city an airport serves: the biggest one close by. Undefined for an airport with no large town near it. */
export function cityOf(airport: Airport): City | undefined {
  const near = CITIES.filter((c) => c.countryCode === airport.countryCode && distanceKm(airport, c) <= CITY_AIRPORT_KM);
  return near.find((c) => c.name === airport.city) ?? near.reduce<City | undefined>((best, c) => (!best || c.population > best.population ? c : best), undefined);
}

/** The airport at exactly this point, which is how the app's own suggestions give one. */
export const airportAt = (p: Point): Airport | undefined => AIRPORTS.find((a) => Math.abs(a.lat - p.lat) < 1e-4 && Math.abs(a.lon - p.lon) < 1e-4);

export function airportPlace(a: Airport): Place {
  return {
    label: a.name, lat: a.lat, lon: a.lon, countryCode: a.countryCode,
    timeZone: timeZoneAt(a), kind: 'airport', code: a.code,
  };
}

/** Airports that can be reached by road, nearest first with a preference for those with more routes. */
export function airportsNear(p: Point, radiusKm: number, limit: number, allowed: (airport: Airport) => boolean = () => true): Airport[] {
  const penaltyKm = ({ code }: Airport) => {
    const destinations = Object.keys(routesFrom(code)).length;
    return destinations >= 80 ? 0 : destinations >= 25 ? 20 : destinations >= 5 ? 50 : 90;
  };
  const ranked = AIRPORTS.map((airport) => ({ airport, km: distanceKm(p, airport) }))
    .filter(({ airport, km }) => km <= radiusKm && allowed(airport))
    .sort((a, b) => a.km + penaltyKm(a.airport) - (b.km + penaltyKm(b.airport)));
  const found: Airport[] = [];
  for (const { airport } of ranked) {
    if (roadDistanceKm(p, airport) !== undefined) found.push(airport);
    if (found.length === limit) break;
  }
  return found;
}
