import { describe, expect, it } from 'vitest';
import type { Journey, TripRequest } from '../../shared/types.ts';
import { findPlaces } from '../src/geocoding/places.ts';
import { inDays, planTrip, trip } from './helpers.ts';

const city = (name: string) => findPlaces(name, 1)[0]!;
const plan = async (from: string, to: string, extra: Partial<TripRequest> = {}) =>
  (await planTrip(trip('newYork', 'london', { origin: city(from), destination: city(to), ...extra }))).journeys;
const modes = (j: Journey) => j.segments.map((s) => s.mode);

describe('a bare city name', () => {
  it('starts and ends at the airport, with no ride there', async () => {
    const [out, back] = await plan('Dallas', 'Chennai', { tripType: 'round-trip', returnDate: inDays(60) });
    expect(modes(out!)).toEqual(['flight']);
    expect(modes(back!)).toEqual(['flight']);
    expect(out!.segments[0]!.to.code).toBe('MAA');
    expect(['DFW', 'DAL']).toContain(out!.segments[0]!.from.code);
    expect(out!.departAt).toBe(out!.segments[0]!.departAt);
    for (const option of out!.flightOptions ?? []) expect(option.segments).toHaveLength(1);
    expect(out!.notices).toEqual([]);
  });

  it('leaves the ride in at an end that is an address', async () => {
    const [journey] = await plan('Dallas', 'Chennai', { destination: { label: 'Anna Nagar', lat: 13.085, lon: 80.21, countryCode: 'IN' } });
    expect(modes(journey!)).toEqual(['flight', expect.stringMatching(/cab|transit/)]);
    const [other] = await plan('Dallas', 'Chennai', { origin: { label: 'Dallas Museum of Art', lat: 32.7877, lon: -96.8009, countryCode: 'US' } });
    expect(modes(other!)).toEqual([expect.stringMatching(/cab|transit/), 'flight']);
  });

  it('uses only the airports of that city', async () => {
    const [journey] = await plan('New York City', 'London');
    for (const { segments: [flight] } of journey!.flightOptions ?? [journey!]) {
      expect(['JFK', 'EWR', 'LGA']).toContain(flight!.from.code);
      expect(['LHR', 'LGW', 'LCY', 'STN', 'LTN']).toContain(flight!.to.code);
    }
  });

  it('flies direct on a medium trip', async () => {
    const [journey] = await plan('Dallas', 'Houston');
    expect(modes(journey!)).toEqual(['flight']);
    expect(journey!.segments[0]!.flights).toHaveLength(1);
  });

  it('takes the usual way on a short trip, from station to station by train', async () => {
    const [near] = await plan('Dallas', 'Fort Worth');
    expect(modes(near!)).toEqual(['transit']);
    const [rail] = await plan('New York City', 'Philadelphia');
    expect(modes(rail!)).toEqual(['train']);
  });

  it('says so when the nearest airport is far away', async () => {
    const [journey] = await plan('Marfa', 'London', { origin: { label: 'Marfa', lat: 30.3095, lon: -104.0206, countryCode: 'US', city: true } });
    expect(modes(journey!)).toEqual(['flight']);
    expect(journey!.notices.join()).toMatch(/Marfa has no airport nearby that suits this trip, so it starts at .+ km away/);
  });
});
