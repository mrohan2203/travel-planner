import { describe, expect, it } from 'vitest';
import type { Itinerary, Offer } from '../../shared/types.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { chooseFlight, switchSegment } from '../src/planner/journeys.ts';
import { lateChecks } from '../src/planner/lateChecks.ts';
import { createProviders } from '../src/providers/registry.ts';
import { localClock } from '../src/util/time.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const at = (iso: string) => Date.parse(iso);
const flightOf = (i: Itinerary) => i.journeys[0]!.segments.find((s) => s.mode === 'flight')!;

describe('being there by a set time', () => {
  it.each([
    ['newYork', 'brooklyn', '10:00'], ['london', 'paris', '09:00'], ['newYork', 'washington', '14:00'],
    ['newYork', 'london', '10:00'], ['london', 'newYork', '18:00'], ['newYork', 'sydney', '12:00'], ['sydney', 'london', '16:00'],
  ] as const)('gets from %s to %s by %s, whichever option is used', async (from, to, arriveBy) => {
    const plan = await planTrip(trip(from, to, { arriveBy }));
    const journey = plan.journeys[0]!;
    expect(localClock(journey.arriveBy!, journey.to.timeZone)).toBe(`${inDays(40)}T${arriveBy}`);
    // Arriving days early would be in time, but useless.
    expect(at(journey.arriveBy!) - at(journey.arriveAt)).toBeLessThan(24 * 3_600_000);
    expect(journey.notices).toEqual([]);
    for (const option of [journey, ...(journey.flightOptions ?? [])]) {
      expect(at(option.segments.at(-1)!.arriveAt)).toBeLessThanOrEqual(at(journey.arriveBy!));
      for (const s of option.segments) if (s.alternative) expect(at(s.alternative.arriveAt)).toBeLessThanOrEqual(at(journey.arriveBy!));
    }
  });

  it('keeps the deadline when a flight or a ride is changed', async () => {
    const plan = await planTrip(trip('newYork', 'london', { arriveBy: '16:00' }));
    const { flightOptions, segments } = plan.journeys[0]!;
    const changed = chooseFlight(plan, flightOptions!.at(-1)!.id)!.journeys[0]!;
    expect(changed.arriveBy).toBe(plan.journeys[0]!.arriveBy);
    expect(changed.lateChecks!.at(-1)).toMatchObject({ kind: 'deadline', spareMin: (at(changed.arriveBy!) - at(changed.arriveAt)) / 60_000 });
    const ride = segments.find((s) => s.alternative)!;
    expect(switchSegment(plan, ride.id)!.journeys[0]!.lateChecks!.some((c) => c.kind === 'deadline')).toBe(true);
  });

  it('works for a round trip, with the return leaving after its own time', async () => {
    const plan = await planTrip(trip('newYork', 'london', { arriveBy: '12:00', tripType: 'round-trip', returnDate: inDays(45) }));
    expect(plan.journeys[1]!.arriveBy).toBeUndefined();
    expect(localClock(plan.journeys[1]!.departAt, 'Europe/London') >= `${inDays(45)}T08:00`).toBe(true);
  });

  it('says so when the time is too soon, in the past or out of reach', async () => {
    const planner = makePlanner(undefined, () => at('2027-03-09T12:00:00Z'));
    const by = (departDate: string, arriveBy: string) => planner.plan(trip('newYork', 'london', { departDate, arriveBy }));
    await expect(by('2027-03-09', '11:00')).rejects.toMatchObject({ code: 'INVALID_DATE', field: 'departDate' });
    await expect(by('2027-03-09', '15:00')).rejects.toMatchObject({ code: 'TOO_EARLY', field: 'departDate' });
    await expect(planner.plan(trip('newYork', 'pitcairn', { departDate: '2027-03-20', arriveBy: '15:00' }))).rejects.toMatchObject({ code: 'NO_ROUTE' });
  });
});

describe('running late', () => {
  it('measures the spare time before bag drop, at a change, and marks tight ones', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const flight = flightOf(plan);
    const leg = (from: string, to: string, layoverMin?: number) => ({ ...flight.flights![0]!, from: { code: from, name: from }, to: { code: to, name: to }, layoverMin });
    const segments = plan.journeys[0]!.segments.map((s) => (s === flight ? { ...s, flights: [leg('JFK', 'BOS', 50), leg('BOS', 'LHR')] } : s));
    const toAirport = segments[0]!;
    expect(lateChecks(segments)).toEqual([
      expect.objectContaining({ kind: 'reach-hub', spareMin: (at(flight.departAt) - at(toAirport.arriveAt)) / 60_000 - 60, tight: false }),
      expect.objectContaining({ kind: 'change', spareMin: -10, tight: true }),
    ]);
  });

  it('names a later flight from the same airport, for every option', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const journey = plan.journeys[0]!;
    expect(journey.backup).toEqual(journey.flightOptions!.find((o) => o.id === journey.flightOptionId)!.backup);
    for (const o of journey.flightOptions!) {
      const flight = o.segments.find((s) => s.mode === 'flight')!;
      expect(at(o.backup!.departAt)).toBeGreaterThan(at(flight.departAt));
      expect(o.backup!.from.code).toBe(flight.from.code);
      expect(chooseFlight(plan, o.id)!.journeys[0]!.backup).toEqual(o.backup);
    }
  });

  it('looks at the next day once when nothing leaves later, and copes when there is nothing', async () => {
    const providers = createProviders({});
    const real = await providers.flight.search({ pairs: [{ from: airportPlace(airportByCode('JFK')!), to: airportPlace(airportByCode('LHR')!) }], departAfter: `${inDays(40)}T20:00:00Z` });
    const [only, next] = [real[0]!, { ...real[0]!, offerId: 'next', serviceKey: 'next', departAt: new Date(at(real[0]!.departAt) + 86_400_000).toISOString(), arriveAt: new Date(at(real[0]!.arriveAt) + 86_400_000).toISOString() }];
    let calls = 0;
    const stub = (second: Offer[]) => async () => (calls++ ? second : [only]);
    providers.flight.search = stub([next]);
    expect((await makePlanner(providers).plan(trip('newYork', 'london'))).journeys[0]!.backup).toMatchObject({ departAt: next.departAt });
    expect(calls).toBe(2);
    calls = 0;
    providers.flight.search = stub([]);
    expect((await makePlanner(providers).plan(trip('newYork', 'london'))).journeys[0]!.backup).toBeUndefined();
  });
});

describe("what the traveller's time is worth", () => {
  it('puts the cheap slow flight first for low values and the dear fast one for high values', async () => {
    const providers = createProviders({});
    const real = await providers.flight.search({ pairs: [{ from: airportPlace(airportByCode('JFK')!), to: airportPlace(airportByCode('LHR')!) }], departAfter: `${inDays(40)}T20:00:00Z` });
    const make = (id: string, usd: number, hours: number): Offer => ({
      ...real[0]!, offerId: id, serviceKey: id, fare: { amountMinor: usd * 100, currency: 'USD' }, arriveAt: new Date(at(real[0]!.departAt) + hours * 3_600_000).toISOString(),
    });
    providers.flight.search = async () => [make('slow', 300, 17), make('fast', 700, 7)];
    const first = async (hourValueUsd?: number) => flightOf(await makePlanner(providers).plan(trip('newYork', 'london', { hourValueUsd }))).serviceKey;
    expect(await first(5)).toBe('slow');
    expect(await first(100)).toBe('fast');
  });
});
