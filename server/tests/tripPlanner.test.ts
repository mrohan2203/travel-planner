import { describe, expect, it } from 'vitest';
import type { Journey } from '../../shared/types.ts';
import { createProviders } from '../src/providers/registry.ts';
import { DEFAULT_TIMING_BUFFERS as B } from '../src/rules/thresholds.ts';
import { distanceKm } from '../src/util/geo.ts';
import { localDate } from '../src/util/time.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

function expectChained(journey: Journey) {
  const { segments } = journey;
  expect(distanceKm(segments[0]!.from, journey.from)).toBeLessThan(0.2);
  expect(distanceKm(segments.at(-1)!.to, journey.to)).toBeLessThan(0.2);
  segments.forEach((s, i) => {
    expect(Date.parse(s.arriveAt)).toBeGreaterThan(Date.parse(s.departAt));
    const next = segments[i + 1];
    if (!next) return;
    expect(Date.parse(next.departAt)).toBeGreaterThanOrEqual(Date.parse(s.arriveAt));
    expect(distanceKm(s.to, next.from)).toBeLessThan(0.2);
  });
}

describe('composing a journey', () => {
  it('links ground, flight and ground for a long trip, with airport buffers', async () => {
    const { journeys, totalFare } = await planTrip(trip('newYork', 'london'));
    const journey = journeys[0]!;
    expectChained(journey);
    expect(journey.segments.map((s) => s.mode === 'flight')).toEqual([false, true, false]);
    expect(journey.segments[1]!.before!.minutes).toBeGreaterThanOrEqual(B.internationalCheckInMin);
    expect(journey.segments[2]!.before!.minutes).toBeGreaterThanOrEqual(B.internationalArrivalMin);
    expect(totalFare.amountMinor).toBe(journey.segments.reduce((n, s) => n + s.fareInDisplayCurrency.amountMinor, 0));
    expect(new Set(journey.segments.map((s) => s.fare.currency))).toEqual(new Set(['USD', 'GBP']));
  });

  it('goes by train at medium distance, through the Channel Tunnel', async () => {
    const journey = (await planTrip(trip('london', 'paris'))).journeys[0]!;
    expectChained(journey);
    expect(journey.segments.map((s) => s.mode)).toContain('train');
  });

  it('flies between islands even when they are close', async () => {
    const journey = (await planTrip(trip('honolulu', 'maui'))).journeys[0]!;
    expectChained(journey);
    expect(journey.segments.map((s) => s.mode)).toContain('flight');
  });

  it('switches from transit to a cab when transit is not running', async () => {
    const sydney = { origin: { label: 'Opera House', lat: -33.8568, lon: 151.2153, countryCode: 'AU' }, destination: { label: 'Parramatta', lat: -33.815, lon: 151.003, countryCode: 'AU' } };
    const day = await planTrip(trip('newYork', 'london', sydney));
    const night = await planTrip(trip('newYork', 'london', { ...sydney, earliestTime: '02:00' }));
    expect(day.journeys[0]!.segments.map((s) => s.mode)).toEqual(['transit']);
    expect(night.journeys[0]!.segments.map((s) => s.mode)).toEqual(['cab']);
  });

  it('explains itself when an address has no airport within reach', async () => {
    await expect(planTrip(trip('newYork', 'pitcairn'))).rejects.toMatchObject({
      code: 'NO_ROUTE', message: expect.stringContaining('no airport can be reached by road within 350 km of Adamstown'),
    });
  });

  it('moves to the next mode when a provider has no departures', async () => {
    const providers = createProviders({});
    providers.train.search = async () => [];
    const journey = (await makePlanner(providers).plan(trip('newYork', 'washington'))).journeys[0]!;
    expect(journey.segments.map((s) => s.mode)).toEqual(['transit']);
    expect(journey.segments[0]!.decision.reason).toContain('No departure by train');
  });

  it('does not reuse a service it was told to avoid', async () => {
    const first = await planTrip(trip('newYork', 'london'));
    const flight = first.journeys[0]!.segments.find((s) => s.mode === 'flight')!;
    const second = await makePlanner().plan(first.request, [flight.serviceKey]);
    expect(second.journeys[0]!.segments.find((s) => s.mode === 'flight')!.serviceKey).not.toBe(flight.serviceKey);
  });
});

describe('round trips and dates', () => {
  it('builds the return as its own segments, on the return date', async () => {
    const { journeys, totalFare } = await planTrip(trip('newYork', 'sydney', { tripType: 'round-trip', returnDate: inDays(50) }));
    const [out, back] = journeys as [Journey, Journey];
    journeys.forEach(expectChained);
    expect(back.from.label).toBe(out.to.label);
    expect(localDate(back.departAt, back.from.timeZone)).toBe(inDays(50));
    expect(totalFare.amountMinor).toBe(out.totalFare.amountMinor + back.totalFare.amountMinor);
  });

  it('allows a same-day return on a short trip', async () => {
    const day = inDays(40);
    const { journeys } = await planTrip(trip('newYork', 'brooklyn', { tripType: 'round-trip', departDate: day, returnDate: day }));
    const stay = Date.parse(journeys[1]!.departAt) - Date.parse(journeys[0]!.arriveAt);
    expect(stay).toBeGreaterThanOrEqual(B.minimumStayMin * 60_000);
  });

  it.each([
    ['a past departure', { departDate: inDays(-3) }, 'departDate'],
    ['a date that does not exist', { departDate: '2027-02-30' }, 'departDate'],
    ['a return before departure', { tripType: 'round-trip', returnDate: inDays(39) }, 'returnDate'],
    ['a missing return', { tripType: 'round-trip' }, 'returnDate'],
    ['a departure too far ahead', { departDate: inDays(400) }, 'departDate'],
  ] as const)('rejects %s', async (_name, extra, field) => {
    await expect(planTrip(trip('newYork', 'london', extra))).rejects.toMatchObject({ code: 'INVALID_DATE', field });
  });

  it('rejects a return that falls before the outbound journey arrives', async () => {
    const request = trip('newYork', 'sydney', { tripType: 'round-trip', returnDate: inDays(40) });
    await expect(planTrip(request)).rejects.toMatchObject({ code: 'RETURN_TOO_EARLY', field: 'returnDate' });
  });

  it('judges "today" by the clock where the trip starts', async () => {
    // 20:00 UTC on 9 March is already 07:00 on 10 March in Sydney.
    const planner = makePlanner(undefined, () => Date.parse('2027-03-09T20:00:00Z'));
    const from = (d: string) => planner.plan(trip('sydney', 'london', { departDate: d }));
    await expect(from('2027-03-09')).rejects.toMatchObject({ code: 'INVALID_DATE' });
    await expect(from('2027-03-10')).resolves.toBeDefined();
  });

  it('starts the next morning, and says so, when nothing is left today', async () => {
    const planner = makePlanner(undefined, () => Date.parse('2027-03-10T03:30:00Z')); // 22:30 in New York
    const journey = (await planner.plan(trip('newYork', 'washington', { departDate: '2027-03-09' }))).journeys[0]!;
    expect(localDate(journey.departAt, journey.from.timeZone)).toBe('2027-03-10');
    expect(journey.notices).toHaveLength(1);
  });
});
