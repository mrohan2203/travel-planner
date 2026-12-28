import { describe, expect, it } from 'vitest';
import { ANY_TIME } from '../../shared/trip.ts';
import type { Journey, Offer } from '../../shared/types.ts';
import { createProviders } from '../src/providers/registry.ts';
import { atLocal, iso, localClock, localDate, MINUTE, ms } from '../src/util/time.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const flightOf = (journey: Journey) => journey.segments.find((s) => s.mode === 'flight')!;
const DAY = inDays(40);
const day = { departDate: DAY, earliestTime: ANY_TIME };

/** Sells a flight at each of these local times on every day searched, all else being equal. */
function flightsAt(...times: string[]) {
  const providers = createProviders({});
  const search = providers.flight.search.bind(providers.flight);
  providers.flight.search = async (query) => {
    const [sample] = await search(query);
    if (!sample) return [];
    const length = ms(sample.arriveAt) - ms(sample.departAt);
    const zone = sample.from.timeZone;
    return times.map((time): Offer => {
      const departAt = atLocal(localDate(query.departAfter, zone), time, zone);
      const { flights: _legs, ...rest } = sample;
      return { ...rest, offerId: `at ${time}`, serviceKey: `at ${time}`, departAt, arriveAt: iso(ms(departAt) + length) };
    }).filter((o) => ms(o.departAt) >= ms(query.departAfter));
  };
  return providers;
}

describe('a search for the whole day', () => {
  it('lists morning flights that an 8:00 start leaves out', async () => {
    const times = async (earliestTime: string) => (await makePlanner(flightsAt('09:30', '20:00')).plan(trip('newYork', 'london', { ...day, earliestTime })))
      .journeys[0]!.flightList!.map((f) => localClock(f.departAt, f.from.timeZone).slice(11)).sort();
    expect(await times('08:00')).toEqual(['20:00']);
    expect(await times(ANY_TIME)).toEqual(['09:30', '20:00']);
  });

  it('has the flights just after midnight, and leaves home the evening before', async () => {
    const [journey] = (await makePlanner(flightsAt('00:40')).plan(trip('newYork', 'london', day))).journeys;
    expect(localClock(flightOf(journey!).departAt, 'America/New_York')).toBe(`${DAY}T00:40`);
    expect(localDate(journey!.departAt, 'America/New_York')).toBe(inDays(39));
    // The ride is timed to the flight and not to the start of the search.
    expect(ms(flightOf(journey!).departAt) - ms(journey!.departAt)).toBeLessThan(6 * 60 * MINUTE);
    expect(journey!.notices[0]).toMatch(/^Your flight leaves early on /);
  });

  it('offers no train of the night before for a morning flight', async () => {
    const [journey] = (await makePlanner(flightsAt('07:07')).plan(trip('newYork', 'london', day))).journeys;
    for (const s of journey!.segments) if (s.alternative) expect(ms(s.arriveAt) - ms(s.alternative.arriveAt)).toBeLessThanOrEqual(120 * MINUTE);
    const dallas = { label: '7575 Frankford Rd', lat: 32.9986, lon: -96.7787, countryCode: 'US' };
    const [early] = (await makePlanner(flightsAt('07:07')).plan(trip('newYork', 'london', { ...day, origin: dallas }))).journeys;
    expect(early!.segments[0]).toMatchObject({ mode: 'cab' });
    expect(early!.segments[0]!.alternative).toBeUndefined();
  });

  it('never lists a flight of the day before', async () => {
    const { journeys } = await planTrip(trip('newYork', 'london', { ...day, tripType: 'round-trip', returnDate: inDays(47) }));
    for (const [i, date] of [DAY, inDays(47)].entries()) {
      for (const f of journeys[i]!.flightList!) expect(localDate(f.departAt, f.from.timeZone)).toBe(date);
    }
  });

  it('goes back no sooner than the way there allows', async () => {
    const { journeys: [out, back] } = await planTrip(trip('newYork', 'washington', { ...day, tripType: 'round-trip', returnDate: DAY }));
    expect(ms(back!.departAt)).toBeGreaterThan(ms(out!.arriveAt));
  });

  it('starts a trip without a flight in the morning', async () => {
    const [journey] = (await planTrip(trip('newYork', 'brooklyn', day))).journeys;
    expect(localClock(journey!.departAt, 'America/New_York') >= `${DAY}T08:00`).toBe(true);
    expect(journey!.segments).toEqual((await planTrip(trip('newYork', 'brooklyn', { departDate: DAY }))).journeys[0]!.segments.map((s) => ({ ...s, id: expect.any(String) })));
  });
});
