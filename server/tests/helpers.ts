import type { Itinerary, TripRequest } from '../../shared/types.ts';
import { TripPlanner } from '../src/planner/tripPlanner.ts';
import { createProviders } from '../src/providers/registry.ts';
import type { Providers } from '../src/providers/types.ts';
import { DEFAULT_MODE_THRESHOLDS, DEFAULT_TIMING_BUFFERS } from '../src/rules/thresholds.ts';
import { DateTime } from 'luxon';

export const PLACES = {
  newYork: { label: 'Empire State Building', lat: 40.7484, lon: -73.9857, countryCode: 'US' },
  brooklyn: { label: 'Prospect Park', lat: 40.6602, lon: -73.969, countryCode: 'US' },
  washington: { label: 'White House', lat: 38.8977, lon: -77.0365, countryCode: 'US' },
  london: { label: '10 Downing Street', lat: 51.5034, lon: -0.1276, countryCode: 'GB' },
  paris: { label: 'Eiffel Tower', lat: 48.8584, lon: 2.2945, countryCode: 'FR' },
  sydney: { label: 'Opera House', lat: -33.8568, lon: 151.2153, countryCode: 'AU' },
  honolulu: { label: 'Waikiki', lat: 21.2828, lon: -157.8374, countryCode: 'US' },
  maui: { label: 'Wailuku', lat: 20.88, lon: -156.5, countryCode: 'US' },
  pitcairn: { label: 'Adamstown', lat: -25.066, lon: -130.1, countryCode: 'PN' },
};

export const inDays = (days: number) => DateTime.utc().plus({ days }).toISODate()!;

export function trip(from: keyof typeof PLACES, to: keyof typeof PLACES, extra: Partial<TripRequest> = {}): TripRequest {
  return {
    origin: PLACES[from], destination: PLACES[to], tripType: 'one-way', departDate: inDays(40),
    earliestTime: '08:00', currency: 'USD', ...extra,
  };
}

export const makePlanner = (providers: Providers = createProviders({}), now?: () => number) =>
  new TripPlanner(providers, DEFAULT_MODE_THRESHOLDS, DEFAULT_TIMING_BUFFERS, now);

export const planTrip = (request: TripRequest): Promise<Itinerary> => makePlanner().plan(request);
