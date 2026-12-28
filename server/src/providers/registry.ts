/**
 * Chooses the provider behind each interface from environment variables. To add
 * a real one: write a class that implements the interface in types.ts, then add
 * a line for it to the matching table below.
 */
import { FirstAirlinePrice, SerpApiAirlinePrices, type AirlinePriceSource } from './live/airlinePrices.ts';
import { DuffelAirlinePrices } from './live/duffelPrices.ts';
import { LiveExchangeRates } from './live/exchangeRates.ts';
import { GoogleFlightsProvider } from './live/googleFlights.ts';
import { AeroDataBoxStatus, type FlightStatusSource } from './live/flightStatus.ts';
import { KiwiProvider } from './live/kiwi.ts';
import { MockCabProvider } from './mock/cab.ts';
import { MockExchangeRates } from './mock/exchangeRates.ts';
import { EstimatedFlightProvider } from './mock/flight.ts';
import type { MockOptions } from './mock/support.ts';
import { MockTrainProvider } from './mock/train.ts';
import { MockTransitProvider } from './mock/transit.ts';
import type { CabProvider, ExchangeRates, FlightProvider, Providers, TrainProvider, TransitProvider } from './types.ts';

type Factories<T> = Record<string, (options: MockOptions, env: NodeJS.ProcessEnv) => T>;

const CAB: Factories<CabProvider> = {
  mock: (o) => new MockCabProvider(o),
  // uber: () => new UberCabProvider(requireEnv('UBER_SERVER_TOKEN')),
};
const TRANSIT: Factories<TransitProvider> = { mock: (o) => new MockTransitProvider(o) };
const TRAIN: Factories<TrainProvider> = { mock: (o) => new MockTrainProvider(o) };
const FLIGHT: Factories<FlightProvider> = {
  mock: (o) => new EstimatedFlightProvider(o),
  kiwi: (o) => new KiwiProvider(new EstimatedFlightProvider(o), o),
  google: (o, env) => new GoogleFlightsProvider(requireEnv(env, 'SERPAPI_API_KEY'), new EstimatedFlightProvider(o), o),
};
const EXCHANGE_RATES: Factories<ExchangeRates> = {
  mock: () => new MockExchangeRates(),
  live: () => new LiveExchangeRates(new MockExchangeRates()),
};

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Set ${name} in .env to use this provider.`);
  return value;
}

function pick<T>(variable: string, table: Factories<T>, env: NodeJS.ProcessEnv, options: MockOptions, preset = 'mock'): T {
  const name = env[variable] || preset;
  const create = table[name];
  if (!create) throw new Error(`${variable}="${name}" is not known. Use one of: ${Object.keys(table).join(', ')}.`);
  return create(options, env);
}

/** The running app uses free live sources unless told otherwise. Tests get the offline ones. */
export const LIVE_DEFAULTS = { FLIGHT_PROVIDER: 'kiwi', EXCHANGE_RATES_PROVIDER: 'live' };

/** Undefined without a key, and then the traveller compares prices by hand. */
export function createAirlinePrices(env: NodeJS.ProcessEnv): AirlinePriceSource | undefined {
  const [duffel, serpApi] = [env.DUFFEL_ACCESS_TOKEN?.trim(), env.SERPAPI_API_KEY?.trim()];
  // Duffel's fares come from the airlines. Google Flights fills in the airlines Duffel does not carry.
  const sources = [...(duffel ? [new DuffelAirlinePrices(duffel)] : []), ...(serpApi ? [new SerpApiAirlinePrices(serpApi)] : [])];
  return sources.length > 1 ? new FirstAirlinePrice(sources) : sources[0];
}

/** Undefined without a key, and then the traveller enters delays by hand. */
export const createFlightStatus = (env: NodeJS.ProcessEnv): FlightStatusSource | undefined =>
  env.AERODATABOX_API_KEY?.trim() ? new AeroDataBoxStatus(env.AERODATABOX_API_KEY.trim()) : undefined;

export function createProviders(
  env: NodeJS.ProcessEnv, options: MockOptions = {}, defaults: Partial<typeof LIVE_DEFAULTS> = {},
): Providers {
  return {
    cab: pick('CAB_PROVIDER', CAB, env, options),
    transit: pick('TRANSIT_PROVIDER', TRANSIT, env, options),
    train: pick('TRAIN_PROVIDER', TRAIN, env, options),
    flight: pick('FLIGHT_PROVIDER', FLIGHT, env, options, defaults.FLIGHT_PROVIDER),
    exchangeRates: pick('EXCHANGE_RATES_PROVIDER', EXCHANGE_RATES, env, options, defaults.EXCHANGE_RATES_PROVIDER),
  };
}
