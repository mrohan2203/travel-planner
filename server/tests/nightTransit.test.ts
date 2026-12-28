import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import type { Place } from '../../shared/types.ts';
import { bookingLinks } from '../src/booking/bookingLinks.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { LegPlanner } from '../src/planner/legs.ts';
import { switchSegment } from '../src/planner/journeys.ts';
import { createProviders } from '../src/providers/registry.ts';
import { DEFAULT_MODE_THRESHOLDS, DEFAULT_TIMING_BUFFERS } from '../src/rules/thresholds.ts';
import { planTrip, trip } from './helpers.ts';

const ZONE = 'Asia/Kolkata';
const airport = airportPlace(airportByCode('MAA')!);
const place = (label: string, lat: number, lon: number): Place => ({ label, lat, lon, kind: 'address', countryCode: 'IN', timeZone: ZONE });
const central = place('Chennai', 13.092, 80.278);
const annaNagar = place('Anna Nagar', 13.085, 80.21);
const at = (clock: string) => DateTime.fromISO(`2027-01-03T${clock}`, { zone: ZONE }).toUTC().toISO()!;
const clock = (iso: string) => DateTime.fromISO(iso, { zone: ZONE }).toFormat('HH:mm');

const legs = new LegPlanner({
  providers: createProviders({}), thresholds: DEFAULT_MODE_THRESHOLDS, buffers: DEFAULT_TIMING_BUFFERS,
  rates: { USD: 1, INR: 90 }, avoid: new Set(),
});
async function hop(from: Place, to: Place, window: { departAfter: string; arriveBy?: string }) {
  const leg = await legs.plan(from, to, window, 'connector');
  if (!('segments' in leg)) throw new Error(leg.failed.join());
  return leg.segments[0]!;
}

describe('leaving Chennai airport at night', () => {
  it('takes the night bus to the centre, with a cab to switch to', async () => {
    const segment = await hop(airport, central, { departAfter: at('01:05') });
    expect(segment.offer).toMatchObject({ mode: 'transit', serviceName: 'Night bus 18A', fare: { currency: 'INR' }, quote: { kind: 'estimate' } });
    expect(Date.parse(segment.offer.departAt)).toBeGreaterThanOrEqual(Date.parse(at('01:05')));
    expect(segment.offer.facts).toContainEqual({ label: 'Bus leaves', value: '01:29 AM (estimated)' });
    expect(segment.alternative!.offer.mode).toBe('cab');
  });

  it('links the night bus to its timetable, not to metro tickets', async () => {
    const { offer } = await hop(airport, central, { departAfter: at('01:05') });
    expect(bookingLinks(offer).map((l) => l.site)).toEqual(['Google Maps', 'MTC night timetable']);
  });

  it('takes a cab where no night bus goes, says why, and offers the first metro', async () => {
    const segment = await hop(airport, annaNagar, { departAfter: at('01:05') });
    expect(segment.offer.mode).toBe('cab');
    expect(segment.decision.note).toBe('No transit found at that hour');
    expect(segment.alternative!.offer.mode).toBe('transit');
    expect(clock(segment.alternative!.offer.departAt)).toBe('05:00');
  });

  it('waits up to 45 minutes for the first metro, but no longer', async () => {
    const early = await hop(airport, annaNagar, { departAfter: at('04:20') });
    expect([early.offer.mode, clock(early.offer.departAt)]).toEqual(['transit', '05:00']);
    expect((await hop(airport, annaNagar, { departAfter: at('04:10') })).offer.mode).toBe('cab');
  });

  it('uses the metro by day', async () => {
    expect((await hop(airport, central, { departAfter: at('09:00') })).offer).toMatchObject({ mode: 'transit', serviceName: 'Metro and bus' });
  });
});

describe('getting to Chennai airport at night', () => {
  it('never arrives late, whichever way is picked', async () => {
    for (const by of ['00:20', '02:30', '03:40', '05:10', '23:50']) {
      const window = { departAfter: DateTime.fromISO(at(by)).minus({ hours: 8 }).toUTC().toISO()!, arriveBy: at(by) };
      for (const to of [central, annaNagar]) {
        const { offer, alternative } = await hop(to, airport, window);
        for (const o of [offer, ...(alternative ? [alternative.offer] : [])]) {
          expect(Date.parse(o.arriveAt)).toBeLessThanOrEqual(Date.parse(window.arriveBy));
          expect(Date.parse(o.departAt)).toBeGreaterThanOrEqual(Date.parse(window.departAfter));
        }
      }
    }
  });
});

describe('transit beside a cab', () => {
  it('is offered on a short hop and can be switched to', async () => {
    const plan = await planTrip(trip('newYork', 'brooklyn', { destination: { label: 'Union Square', lat: 40.7359, lon: -73.9674, countryCode: 'US' } }));
    const [segment] = plan.journeys[0]!.segments;
    expect(segment).toMatchObject({ mode: 'cab', alternative: { mode: 'transit' } });
    expect(segment!.decision.note).toBeUndefined();
    expect(switchSegment(plan, segment!.id)!.journeys[0]!.segments[0]).toMatchObject({ mode: 'transit', switched: true, alternative: { mode: 'cab' } });
  });

  it('is left out when it would arrive too late for a same-day return', async () => {
    const day = DateTime.utc().plus({ days: 40 }).toISODate()!;
    const chennai = { origin: airport, destination: annaNagar, tripType: 'round-trip' as const, departDate: day, returnDate: day, earliestTime: '01:00' };
    const [out, back] = (await planTrip(trip('newYork', 'london', chennai))).journeys;
    expect(out!.segments[0]).toMatchObject({ mode: 'cab' });
    expect(Date.parse(back!.departAt)).toBeLessThan(Date.parse(`${day}T00:00:00Z`));
    expect(out!.segments[0]!.alternative).toBeUndefined();
  });
});
