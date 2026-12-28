/**
 * Live flight status from AeroDataBox, through api.market. It needs a key. The
 * free plan is for personal use, and allows about 200 lookups:
 * https://api.market/store/aedbx/aerodatabox
 */
import { z } from 'zod';
import type { FlightLeg, RunningStatus } from '../../../../shared/types.ts';
import { MINUTE } from '../../util/time.ts';

export interface FlightStatusSource {
  readonly name: string;
  /** Undefined when the source does not know the flight. */
  check(leg: FlightLeg): Promise<RunningStatus | undefined>;
}

const URL_BASE = 'https://prod.api.market/api/v1/aedbx/aerodatabox/flights/number';
const TIMEOUT_MS = 10_000;

const time = z.object({ utc: z.string() }).nullish();
const movement = z.object({
  airport: z.object({ iata: z.string().nullish() }).nullish(),
  scheduledTime: time, revisedTime: time, predictedTime: time,
  terminal: z.string().nullish(), gate: z.string().nullish(), baggageBelt: z.string().nullish(),
});
const flight = z.object({ status: z.string().nullish(), departure: movement, arrival: movement });

/** Times look like "2026-12-26 18:25Z". */
const instant = (t: z.infer<typeof time>): number => (t ? Date.parse(t.utc.replace(' ', 'T')) : NaN);

function lateBy(m: z.infer<typeof movement>): number | undefined {
  const minutes = (instant(m.revisedTime ?? m.predictedTime) - instant(m.scheduledTime)) / MINUTE;
  return Number.isFinite(minutes) ? Math.round(minutes) : undefined;
}

export class AeroDataBoxStatus implements FlightStatusSource {
  readonly name = 'AeroDataBox';
  private readonly key: string;

  constructor(key: string) {
    this.key = key;
  }

  async check(leg: FlightLeg): Promise<RunningStatus | undefined> {
    if (!leg.number) return undefined;
    const response = await fetch(`${URL_BASE}/${encodeURIComponent(leg.number.replace(/\s/g, ''))}/${leg.departLocal.slice(0, 10)}`, {
      headers: { 'x-api-market-key': this.key, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 204 || response.status === 404) return undefined;
    if (!response.ok) throw new Error(`AeroDataBox answered ${response.status}.`);
    const answer: unknown = await response.json();
    // One number can fly several legs in a day.
    const found = (Array.isArray(answer) ? answer : []).map((f) => flight.safeParse(f)).flatMap((f) => (f.success ? [f.data] : []))
      .find((f) => f.departure.airport?.iata === leg.from.code && f.arrival.airport?.iata === leg.to.code);
    if (!found) return undefined;
    const { departure, arrival, status } = found;
    const departLate = lateBy(departure) ?? 0;
    return {
      // Until the arrival is revised, a late start is taken to mean a late landing.
      departLate, arriveLate: lateBy(arrival) ?? Math.max(0, departLate), source: 'live', checkedAt: new Date().toISOString(),
      ...(/^cancell?ed$/i.test(status ?? '') ? { cancelled: true } : {}),
      ...(status && status !== 'Unknown' ? { status: status.replace(/([a-z])([A-Z])/g, '$1 $2') } : {}),
      ...(departure.terminal ? { departTerminal: departure.terminal } : {}), ...(departure.gate ? { gate: departure.gate } : {}),
      ...(arrival.terminal ? { arriveTerminal: arrival.terminal } : {}), ...(arrival.baggageBelt ? { belt: arrival.baggageBelt } : {}),
    };
  }
}
