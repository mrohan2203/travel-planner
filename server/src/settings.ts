/** Puts the app together from the settings, for whichever way it is hosted. */
import { createApp, type AppDependencies } from './app.ts';
import { createAssistant } from './assistant/assistant.ts';
import { BookingAgent } from './booking/bookingAgent.ts';
import type { TripStore } from './booking/store.ts';
import type { Accounts } from './account/accounts.ts';
import { createGeocoder } from './geocoding/geocoders.ts';
import { TripPlanner } from './planner/tripPlanner.ts';
import { FailureSwitch } from './providers/mock/support.ts';
import { createAirlinePrices, createFlightStatus, createProviders, LIVE_DEFAULTS } from './providers/registry.ts';
import { loadModeThresholds, loadTimingBuffers } from './rules/thresholds.ts';

type Env = NodeJS.ProcessEnv;

const PROVIDER_VARIABLES = ['CAB_PROVIDER', 'TRANSIT_PROVIDER', 'TRAIN_PROVIDER', 'FLIGHT_PROVIDER'];

export function bookingModeFrom(env: Env): AppDependencies['bookingMode'] {
  const mode = env.BOOKING_MODE || 'links';
  if (mode !== 'links' && mode !== 'simulate') throw new Error('Set BOOKING_MODE to links or simulate.');
  return mode;
}

/** A whole number from the settings. Undefined when it is not set. */
export function wholeNumber(env: Env, name: string): number | undefined {
  const value = env[name]?.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`Set ${name} to a whole number.`);
  return Number(value);
}

export type Hosting = Pick<AppDependencies, 'store' | 'accounts' | 'mailer' | 'trustProxy' | 'retentionDays' | 'finishLater'>;

export function appFrom(env: Env, hosting: Hosting) {
  // The live sources only search, so their bookings are simulated too.
  const mockProviders = PROVIDER_VARIABLES.some((name) => ['mock', 'google', 'kiwi'].includes(env[name] || 'mock'));
  const failures = mockProviders && env.ALLOW_FAILURE_SIMULATION !== 'false' ? new FailureSwitch() : undefined;
  const providers = createProviders(env, { failures, latencyMs: 500 }, LIVE_DEFAULTS);
  return createApp({
    geocoder: createGeocoder(env),
    planner: new TripPlanner(providers, loadModeThresholds(env), loadTimingBuffers(env)),
    agent: new BookingAgent(providers),
    mockProviders,
    liveFlights: providers.flight.live ? providers.flight.name : null,
    airlinePrices: createAirlinePrices(env),
    flightStatus: createFlightStatus(env),
    bookingMode: bookingModeFrom(env),
    uberClientId: env.UBER_CLIENT_ID?.trim() || undefined,
    failures,
    cronSecret: env.CRON_SECRET?.trim() || undefined,
    assistant: createAssistant(env),
    limitRequests: env.REQUEST_LIMITS !== 'off',
    ...hosting,
  });
}

const DAY_MS = 86_400_000;

/** Deletes what has expired and, with a number of days, the trips and searches that were over before then. */
export async function tidyUp(store: TripStore, accounts: Accounts | undefined, retentionDays: number | undefined): Promise<void> {
  try {
    const cutoff = retentionDays && Date.now() - retentionDays * DAY_MS;
    await accounts?.tidy(cutoff);
    if (!cutoff) return;
    const deleted = await store.deleteEndedBefore(cutoff);
    if (deleted) console.log(`Deleted ${deleted} finished trip${deleted > 1 ? 's' : ''}, more than ${retentionDays} days old.`);
  } catch (error) {
    console.error('Old trips could not be deleted.', error);
  }
}
