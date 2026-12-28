import { describe, expect, it } from 'vitest';
import type { Itinerary } from '../../shared/types.ts';
import { taxiFare, taxiTariffAt } from '../src/data/tariffs.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { repeatSwitches, switchSegment } from '../src/planner/journeys.ts';
import { createProviders } from '../src/providers/registry.ts';
import { makePlanner, planTrip, trip } from './helpers.ts';

const at = (iso: string) => Date.parse(iso);
const segments = (i: Itinerary, journey = 0) => i.journeys[journey]!.segments;

describe('a cab beside every transit segment', () => {
  it('comes with its own price and still makes the flight', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const [toAirport, flight, toDoor] = segments(plan);
    for (const s of [toAirport!, toDoor!]) {
      expect(s.mode).toBe('transit');
      expect(s.alternative).toMatchObject({ mode: 'cab', serviceName: 'Taxi', quote: { kind: 'tariff' } });
    }
    expect(toAirport!.alternative!.fare.amountMinor).toBeGreaterThan(toAirport!.fare.amountMinor);
    expect(at(flight!.departAt) - at(toAirport!.alternative!.arriveAt)).toBeGreaterThanOrEqual(150 * 60_000);
    expect(at(toDoor!.alternative!.departAt)).toBeGreaterThanOrEqual(at(flight!.arriveAt) + 60 * 60_000);
    expect(flight!.alternative).toBeUndefined();
  });

  it('is there for a trip inside one city too, and missing when no cab runs', async () => {
    expect(segments(await planTrip(trip('newYork', 'brooklyn')))[0]!.alternative?.mode).toBe('cab');
    const providers = createProviders({});
    providers.cab.search = async () => { throw new Error('down'); };
    const plan = await makePlanner(providers).plan(trip('newYork', 'brooklyn'));
    expect(segments(plan)[0]).toMatchObject({ mode: 'transit' });
    expect(segments(plan)[0]!.alternative).toBeUndefined();
  });

  it('updates the times, waits and totals when switched, and can be switched back', async () => {
    const plan = await planTrip(trip('newYork', 'london', { tripType: 'round-trip', returnDate: '2027-06-20', departDate: '2027-06-10' }));
    const [transit, flight] = segments(plan);
    const cab = transit!.alternative!;
    const switched = switchSegment(plan, transit!.id)!;
    const [first, second] = segments(switched);
    expect(first).toMatchObject({ id: transit!.id, mode: 'cab', switched: true, alternative: { mode: 'transit' } });
    expect(switched.journeys[0]!.departAt).toBe(cab.departAt);
    expect(second!.before!.minutes).toBe((at(flight!.departAt) - at(cab.arriveAt)) / 60_000);
    const extra = cab.fareInDisplayCurrency.amountMinor - transit!.fareInDisplayCurrency.amountMinor;
    expect(switched.totalFare.amountMinor).toBe(plan.totalFare.amountMinor + extra);
    expect(switched.journeys[1]).toEqual(plan.journeys[1]);
    expect(switchSegment(switched, transit!.id)).toMatchObject({ totalFare: plan.totalFare, journeys: [{ departAt: plan.journeys[0]!.departAt }, {}] });
    expect(switchSegment(plan, flight!.id)).toBeUndefined();
  });

  it('keeps the cab when the trip is planned again', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const switched = switchSegment(plan, segments(plan)[0]!.id)!;
    const again = repeatSwitches(switched, await planTrip(trip('newYork', 'london')));
    expect(segments(again).map((s) => s.mode)).toEqual(['cab', 'flight', 'transit']);
  });
});

describe('Dallas and Chennai cab fares', () => {
  const airport = (code: string) => airportPlace(airportByCode(code)!);
  const downtown = { lat: 32.781, lon: -96.797 };
  const north = { lat: 32.998, lon: -96.778 };

  it('uses the Dallas flat fare downtown, the meter elsewhere and the airport minimum', () => {
    const dallas = taxiTariffAt(north)!;
    expect(taxiFare(dallas, 32, 50, downtown, airport('DFW'))).toBe(55);
    // 3.00 + 20 miles at 2.80 + 10 waiting minutes at 0.40
    expect(taxiFare(dallas, 32.18, 50, north, airport('DFW'))).toBeCloseTo(63);
    expect(taxiFare(dallas, 3, 8, airport('DFW'), { lat: 32.9, lon: -97.0 })).toBe(22);
  });

  it('adds the Chennai night charge between midnight and 5 AM', () => {
    const chennai = taxiTariffAt({ lat: 13.05, lon: 80.21 })!;
    expect(chennai.reported).toBe(true);
    const fare = (hour: number) => taxiFare(chennai, 12, 30, airport('MAA'), { lat: 13.05, lon: 80.21 }, hour);
    expect(fare(14)).toBe(394);
    expect(fare(3)).toBe(544);
  });
});
