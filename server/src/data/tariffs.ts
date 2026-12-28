/**
 * Published taxi and transit fares for the cities where they could be checked.
 * Everywhere else uses a country price level. Checked December 2026.
 */
import type { TransitHours } from '../../../shared/types.ts';
import { distanceKm, type Point } from '../util/geo.ts';

export interface TaxiTariff extends Point {
  city: string;
  radiusKm: number;
  currency: string;
  /** Starting charge, and the distance it covers. */
  start: number;
  includedKm: number;
  /** Price per km up to each distance. The last row covers the rest. */
  perKm: [untilKm: number, rate: number][];
  /** Charged while stopped or slow. */
  perWaitingMin: number;
  minimum: number;
  /** Surcharges on every trip. */
  extras: number;
  /** Fares and surcharges for one airport. `flat` applies within flatRadiusKm of the city centre. */
  /** `minimum` applies to metered trips from the airport. */
  airports: Record<string, { flat?: number; pickup?: number; either?: number; minimum?: number }>;
  flatRadiusKm: number;
  /** Added to trips that start in these local hours. */
  night?: { fromHour: number; untilHour: number; extra: number };
  /** True when no authority sets the fare, and these figures come from fares reported by others. */
  reported?: boolean;
  source: string;
}

const MILE = 1.609;

export const TAXI_TARIFFS: TaxiTariff[] = [
  {
    city: 'New York', lat: 40.758, lon: -73.98, radiusKm: 35, currency: 'USD',
    start: 3, includedKm: 0, perKm: [[Infinity, 3.5 / MILE]], perWaitingMin: 0.7, minimum: 3,
    extras: 1.5 + 2.5 + 0.75, // improvement and MTA surcharges, then the two Manhattan congestion charges
    airports: { JFK: { flat: 70, pickup: 2 }, LGA: { either: 5, pickup: 2 }, EWR: { either: 20 } }, flatRadiusKm: 10,
    source: 'NYC Taxi and Limousine Commission',
  },
  {
    city: 'San Francisco', lat: 37.775, lon: -122.42, radiusKm: 25, currency: 'USD',
    start: 4.15, includedKm: 0.2 * MILE, perKm: [[Infinity, 3.25 / MILE]], perWaitingMin: 0.65, minimum: 4.15, extras: 0,
    airports: { SFO: { pickup: 6 } }, flatRadiusKm: 0, source: 'SFMTA',
  },
  {
    // TfL prints a fare range by distance. This line runs through the middle of it.
    city: 'London', lat: 51.507, lon: -0.128, radiusKm: 30, currency: 'GBP',
    start: 5.4, includedKm: 0, perKm: [[Infinity, 5.3 / MILE]], perWaitingMin: 0, minimum: 4.4, extras: 0,
    airports: { LHR: { pickup: 1.6 } }, flatRadiusKm: 0, source: 'Transport for London, 2026 fare card',
  },
  {
    // Airport fares are 56 or 65 euros (CDG) and 36 or 45 (Orly), by side of the river. The middle is used.
    city: 'Paris', lat: 48.857, lon: 2.352, radiusKm: 30, currency: 'EUR',
    start: 3, includedKm: 0, perKm: [[Infinity, 1.3]], perWaitingMin: 39.55 / 60, minimum: 8, extras: 0,
    airports: { CDG: { flat: 60.5 }, ORY: { flat: 40.5 } }, flatRadiusKm: 7, source: 'the 2026 Paris taxi tariff',
  },
  {
    city: 'Berlin', lat: 52.52, lon: 13.405, radiusKm: 30, currency: 'EUR',
    start: 4.3, includedKm: 0, perKm: [[3, 2.8], [7, 2.6], [Infinity, 2.1]], perWaitingMin: 0, minimum: 4.3, extras: 0,
    airports: { BER: { pickup: 1.5 } }, flatRadiusKm: 0, source: 'the Berlin taxi tariff',
  },
  {
    city: 'Tokyo', lat: 35.685, lon: 139.75, radiusKm: 25, currency: 'JPY',
    start: 500, includedKm: 1, perKm: [[Infinity, 100 / 0.232]], perWaitingMin: 0, minimum: 500, extras: 0,
    airports: {}, flatRadiusKm: 0, source: 'the Tokyo taxi tariff of April 2026',
  },
  {
    city: 'Singapore', lat: 1.33, lon: 103.83, radiusKm: 30, currency: 'SGD',
    start: 4.6, includedKm: 1, perKm: [[10, 0.27 / 0.4], [Infinity, 0.27 / 0.35]], perWaitingMin: 0.36, minimum: 4.6, extras: 0,
    airports: { SIN: { pickup: 6 } }, flatRadiusKm: 0, source: 'ComfortDelGro',
  },
  {
    city: 'Bengaluru', lat: 12.972, lon: 77.594, radiusKm: 45, currency: 'INR',
    start: 105, includedKm: 4, perKm: [[Infinity, 24 * 1.05]], perWaitingMin: 1, minimum: 105, extras: 0,
    airports: {}, flatRadiusKm: 0, source: 'the Karnataka uniform cab fare, with 5% GST',
  },
  {
    // Leaves out the fuel surcharge the city allows, about a dollar, because it changes every quarter.
    city: 'Dallas', lat: 32.78, lon: -96.8, radiusKm: 36, currency: 'USD',
    start: 3, includedKm: 0, perKm: [[Infinity, 2.8 / MILE]], perWaitingMin: 0.4, minimum: 3, extras: 0,
    airports: { DFW: { flat: 55, minimum: 22 }, DAL: { flat: 26, minimum: 10 } }, flatRadiusKm: 2.5, source: 'Dallas City Code',
  },
  {
    // Tamil Nadu sets fares for autos but not for cabs. This line fits the 2026 prepaid counter
    // fares reported for ten places 7 to 35 km from the airport.
    city: 'Chennai', lat: 13.05, lon: 80.22, radiusKm: 35, currency: 'INR',
    start: 130, includedKm: 0, perKm: [[Infinity, 22]], perWaitingMin: 0, minimum: 200, extras: 0,
    airports: {}, flatRadiusKm: 0, night: { fromHour: 0, untilHour: 5, extra: 150 }, reported: true,
    source: 'the airport prepaid counter, 2026',
  },
  {
    city: 'Mumbai', lat: 19.02, lon: 72.86, radiusKm: 35, currency: 'INR',
    start: 33, includedKm: 1.5, perKm: [[Infinity, 21.9]], perWaitingMin: 0, minimum: 33, extras: 0,
    airports: {}, flatRadiusKm: 0, source: 'the Mumbai taxi tariff of September 2026',
  },
  {
    city: 'Dubai', lat: 25.2, lon: 55.28, radiusKm: 40, currency: 'AED',
    start: 5, includedKm: 0, perKm: [[Infinity, 2.2]], perWaitingMin: 0, minimum: 13, extras: 0,
    airports: { DXB: { pickup: 20 } }, flatRadiusKm: 0, source: 'the Dubai RTA taxi tariff',
  },
  {
    city: 'Sydney', lat: -33.87, lon: 151.21, radiusKm: 45, currency: 'AUD',
    start: 5.17, includedKm: 0, perKm: [[12, 2.61], [Infinity, 2.37]], perWaitingMin: 1.13, minimum: 5.17, extras: 0,
    airports: { SYD: { flat: 60 } }, flatRadiusKm: 4, source: 'Transport for NSW',
  },
];

export const taxiTariffAt = (p: Point): TaxiTariff | undefined =>
  TAXI_TARIFFS.find((t) => distanceKm(p, t) <= t.radiusKm);

/** Share of a drive spent stopped or crawling, when the meter runs on time. */
const WAITING_SHARE = 0.2;

export function taxiFare(
  t: TaxiTariff, roadKm: number, driveMin: number, from: Point & { code?: string }, to: Point & { code?: string },
  /** Local hour when the trip starts. */
  hour = 12,
): number {
  const pickup = from.code ? (t.airports[from.code]?.pickup ?? 0) : 0;
  const airport = t.airports[from.code ?? ''] ?? t.airports[to.code ?? ''];
  const cityEnd = t.airports[from.code ?? ''] ? to : from;
  if (airport?.flat && distanceKm(cityEnd, t) <= t.flatRadiusKm) return airport.flat + t.extras + pickup;

  let metered = t.start;
  let done = t.includedKm;
  for (const [until, rate] of t.perKm) {
    if (roadKm <= done) break;
    metered += (Math.min(roadKm, until) - done) * rate;
    done = Math.min(roadKm, until);
  }
  metered += driveMin * WAITING_SHARE * t.perWaitingMin;
  const minimum = Math.max(t.minimum, t.airports[from.code ?? '']?.minimum ?? 0);
  const night = t.night && hour >= t.night.fromHour && hour < t.night.untilHour ? t.night.extra : 0;
  return Math.max(minimum, metered) + t.extras + pickup + (airport?.either ?? 0) + night;
}

export interface TransitTariff extends Point {
  city: string;
  radiusKm: number;
  currency: string;
  fare: (roadKm: number, airport: string | undefined) => number | undefined;
  source: string;
  /** First and last departures, local time. Cities without them use USUAL_HOURS. */
  hours?: { first: string; last: string };
}

/** Assumed where a city has no hours of its own here. */
const USUAL_HOURS = { first: '05:00', last: '23:45' };

/** When ordinary transit runs at a place. */
export function transitHoursAt(p: Point): TransitHours {
  const known = TRANSIT_TARIFFS.find((t) => distanceKm(p, t) <= t.radiusKm)?.hours;
  return { ...(known ?? USUAL_HOURS), assumed: !known };
}

/** `fare` returns undefined for trips the published fare does not cover. */
export const TRANSIT_TARIFFS: TransitTariff[] = [
  {
    city: 'New York', lat: 40.73, lon: -73.95, radiusKm: 25, currency: 'USD',
    // The airport fares include the AirTrain: subway to JFK, NJ Transit to Newark.
    fare: (_km, airport) => (airport === 'JFK' ? 11.75 : airport === 'EWR' ? 16.8 : 3), source: 'MTA, 2026',
    // The subway runs all night: https://www.mta.info/press-release/mta-restore-24-hour-subway-service-monday-may-17
    hours: { first: '00:00', last: '23:59' },
  },
  {
    // 3.10 pounds for one zone, rising to 5.90 for six.
    city: 'London', lat: 51.507, lon: -0.128, radiusKm: 28, currency: 'GBP',
    fare: (km, airport) => (airport === 'LHR' ? 5.9 : airport ? undefined : Math.min(5.9, 3.1 + (2.8 * km) / 30)),
    source: 'Transport for London, March 2026',
  },
  {
    city: 'Paris', lat: 48.857, lon: 2.352, radiusKm: 35, currency: 'EUR',
    fare: (_km, airport) => (airport === 'CDG' || airport === 'ORY' ? 14.9 : 2.6), source: 'Ile-de-France Mobilites, January 2027',
  },
  {
    // A 3-hour local pass, which covers the train to the airport.
    city: 'Dallas', lat: 32.85, lon: -96.85, radiusKm: 32, currency: 'USD',
    fare: () => 3, source: 'DART, 2026',
    // The Orange Line, both ways, from 21 December 2026: https://dallaslightrail.com/timetable/
    hours: { first: '04:15', last: '23:45' },
  },
  {
    city: 'Chennai', lat: 13.05, lon: 80.22, radiusKm: 20, currency: 'INR',
    fare: (km) => (km <= 2 ? 10 : km <= 5 ? 20 : km <= 12 ? 30 : km <= 21 ? 40 : 50), source: 'Chennai Metro',
    // https://www.dtnext.in/amp/story/news/chennai/chennai-metro-trains-to-operate-on-sunday-schedule-on-dec-25
    hours: { first: '05:00', last: '23:00' },
  },
  {
    city: 'Bengaluru', lat: 12.972, lon: 77.594, radiusKm: 25, currency: 'INR',
    fare: (km, airport) => (airport ? undefined : km <= 2 ? 11 : Math.min(95, 11 + (84 * (km - 2)) / 23)), source: 'Namma Metro, February 2026',
  },
];
