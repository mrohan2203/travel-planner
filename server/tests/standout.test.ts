/** Passenger rights, time in the city, stays on the way and meeting people who start elsewhere. */
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { owedNow } from '../../shared/rights.ts';
import { delayKey } from '../../shared/tripDay.ts';
import type { FlightLeg, Itinerary, Offer, RunningStatus, Segment, Stopovers } from '../../shared/types.ts';
import { ifCancelled } from '../../web/src/advice.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { Store } from '../src/booking/store.ts';
import { rightsOf } from '../src/data/passengerRights.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { stopChecks } from '../src/planner/stopChecks.ts';
import { createProviders } from '../src/providers/registry.ts';
import type { WeekQuery } from '../src/providers/types.ts';
import { makePlanner, planTrip, trip } from './helpers.ts';

const place = (code: string) => airportPlace(airportByCode(code)!);
/** Such as offer('Lufthansa', 'DFW', 'FRA', 'MAA'). */
function offer(airlines: string | string[], codes: string[], extra: Partial<Offer> = {}): Offer {
  const flights = codes.slice(1).map((to, i): FlightLeg => ({
    airline: Array.isArray(airlines) ? airlines[i]! : airlines, number: `XX ${i + 1}`, from: { code: codes[i]!, name: codes[i]! }, to: { code: to, name: to },
    departLocal: '2027-02-10T08:00', arriveLocal: '2027-02-10T10:00', durationMin: 120, ...(i < codes.length - 2 ? { layoverMin: 120 } : {}),
  }));
  return { from: place(codes[0]!), to: place(codes.at(-1)!), flights, mode: 'flight', ...extra } as Offer;
}
const laws = (o: Offer) => rightsOf(o).map((r) => r.law);
const amounts = (o: Offer, law: string) => rightsOf(o).find((r) => r.law === law)?.pays.map((p) => [p.lateMin / 60, p.amount.amountMinor / 100]);

describe('passenger rights', () => {
  it('covers every flight that leaves the EU, by distance', () => {
    expect(amounts(offer('Lufthansa', ['FRA', 'CDG']), 'EU')).toEqual([[3, 250]]);
    expect(amounts(offer('Turkish Airlines', ['FRA', 'IST']), 'EU')).toEqual([[3, 400]]);
    expect(amounts(offer('Qatar Airways', ['FRA', 'DOH', 'MAA']), 'EU')).toEqual([[3, 300], [4, 600]]);
    // Over 3,500 km, but within the EU.
    expect(amounts(offer('Iberia', ['HEL', 'TFS']), 'EU')).toEqual([[3, 400]]);
  });

  it('covers flights into the EU only on its own airlines', () => {
    expect(laws(offer('Lufthansa', ['MAA', 'FRA']))).toEqual(['EU']);
    expect(laws(offer('Air India', ['MAA', 'FRA']))).toEqual([]);
    expect(laws(offer(['Air India', 'Lufthansa'], ['MAA', 'DEL', 'FRA'], { oneTicket: true }))).toEqual([]);
    // Only changing planes there is not enough.
    expect(laws(offer('Lufthansa', ['DFW', 'FRA', 'MAA']))).toEqual(['US']);
    const flownByOther = offer('Lufthansa', ['MAA', 'FRA']);
    flownByOther.flights![0]!.flownBy = 'Air India';
    expect(laws(flownByOther)).toEqual([]);
  });

  it('covers the UK, Canada and the US by their own rules', () => {
    expect(amounts(offer('Emirates', ['LHR', 'DXB']), 'UK')).toEqual([[3, 260], [4, 520]]);
    expect(laws(offer('British Airways', ['JFK', 'LHR']))).toEqual(['UK', 'US']);
    expect(laws(offer('British Airways', ['LHR', 'CDG']))).toEqual(['UK']);
    expect(laws(offer('Air France', ['LHR', 'CDG']))).toEqual(['EU', 'UK']);
    expect(amounts(offer('Air Canada', ['YYZ', 'YVR']), 'Canada')).toEqual([[3, 400], [6, 700], [9, 1000]]);
    expect(rightsOf(offer('Delta Air Lines', ['JFK', 'LAX']))[0]).toMatchObject({ law: 'US', pays: [], refundAfterMin: 180 });
    expect(rightsOf(offer('Qatar Airways', ['DFW', 'DOH', 'MAA']))[0]).toMatchObject({ law: 'US', refundAfterMin: 360 });
  });

  it('looks at each ticket by itself', () => {
    const [us, ...others] = rightsOf(offer(['Qatar Airways', 'Akasa Air'], ['DFW', 'DOH', 'BOM'], { oneTicket: false }));
    expect(us).toMatchObject({ law: 'US', onlyFor: ['XX 1'] });
    expect(others).toEqual([]);
  });

  it('says what is due once a flight runs late', () => {
    const o = offer('Qatar Airways', ['FRA', 'DOH', 'MAA']);
    const segment = { ...o, id: 's', rights: rightsOf(o) } as Segment;
    const owed = (leg: number, status: Partial<RunningStatus>) => owedNow(segment, { [delayKey('s', leg)]: { departLate: 0, arriveLate: 0, source: 'entered', checkedAt: '', ...status } }).map((x) => x.amount!.amountMinor / 100);
    expect(owed(1, { arriveLate: 179 })).toEqual([]);
    expect(owed(1, { arriveLate: 180 })).toEqual([300]);
    expect(owed(1, { arriveLate: 240 })).toEqual([600]);
    // A late first flight owes nothing if the last one still lands on time.
    expect(owed(0, { arriveLate: 300 })).toEqual([]);
    expect(owed(0, { cancelled: true })).toEqual([600]);
    const us = { ...segment, rights: rightsOf(offer('Qatar Airways', ['DFW', 'DOH', 'MAA'])) };
    expect(owedNow(us, { [delayKey('s', 1)]: { departLate: 0, arriveLate: 400, source: 'entered', checkedAt: '' } })).toMatchObject([{ refund: true }]);
  });

  it('is part of every flight on offer, and of the helper’s answer', async () => {
    const plan = await planTrip(trip('london', 'newYork'));
    for (const o of plan.journeys[0]!.flightOptions!) expect(o.segments.find((s) => s.mode === 'flight')!.rights!.map((r) => r.law)).toEqual(expect.arrayContaining(['UK', 'US']));
    expect(ifCancelled(plan)[0]!.title).toContain('rules cover');
    expect(ifCancelled(await planTrip(trip('newYork', 'brooklyn')))[0]!.title).toBe('There is no flight in this trip');
  });
});

describe('time in the city between flights', () => {
  const wait = (arriveLocal: string, layoverMin: number) => {
    const o = offer('Qatar Airways', ['DFW', 'DOH', 'MAA']);
    Object.assign(o.flights![0]!, { arriveLocal, layoverMin });
    return stopChecks(o)[0]!.city;
  };
  it('takes off passport control, the rides and check-in, and leaves out the night', () => {
    const day = wait('2027-02-10T07:00', 12 * 60)!;
    expect(day.name).toBe('Doha');
    expect(day.minutes).toBeGreaterThan(5 * 60);
    expect(day.minutes).toBeLessThan(8.5 * 60);
    expect(wait('2027-02-10T07:00', 4 * 60)).toBeUndefined();
    expect(wait('2027-02-10T21:00', 10 * 60)).toBeUndefined();
  });
});

const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));
/** The app with a flight source that knows the cheapest flight of each day. */
async function start(cheapest?: (q: WeekQuery) => Promise<Record<string, Offer | null>>) {
  const providers = createProviders({});
  if (cheapest) providers.flight.cheapestByDay = cheapest;
  const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'links' });
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
}

describe('a stay on the way', () => {
  const fake = (seen: WeekQuery[] = []) => async (q: WeekQuery) => {
    seen.push(q);
    return Object.fromEntries(q.dates.map((date, i) => [date, {
      ...offer('Qatar Airways', [q.pairs[0]!.from.code!, q.pairs[0]!.to.code!]), offerId: date, serviceName: 'Test 1',
      departAt: `${date}T12:00:00.000Z`, arriveAt: `${date}T20:00:00.000Z`, fare: { amountMinor: 10_000 + i * 1000, currency: 'USD' }, quote: { kind: 'live', note: '' },
    } as Offer]));
  };

  it('prices one to three nights, counted from the day of landing', async () => {
    const seen: WeekQuery[] = [];
    const call = await start(fake(seen));
    const plan = (await call('/itineraries', trip('newYork', 'sydney'))).body as Itinerary;
    expect(plan.stopovers).toBe(true);
    const { status, body } = await call(`/itineraries/${plan.id}/stopovers`, {});
    const { stops } = body as Stopovers;
    expect(status).toBe(200);
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.length).toBeLessThanOrEqual(3);
    expect(new Set(stops.map((s) => s.city)).size).toBe(stops.length);
    for (const s of stops) {
      expect(s.stays.map((x) => x.nights)).toEqual([1, 2, 3]);
      expect(s.stays[0]!.total.amountMinor).toBe(20_000);
    }
    expect(seen).toHaveLength(2 * stops.length);
  });

  it('leaves out stays that would eat up a round trip, and cities that did not answer', async () => {
    const { departDate } = trip('newYork', 'sydney');
    const returnDate = new Date(Date.parse(departDate) + 4 * 86_400_000).toISOString().slice(0, 10);
    const call = await start(fake());
    const plan = (await call('/itineraries', trip('newYork', 'sydney', { tripType: 'round-trip', returnDate }))).body as Itinerary;
    const { stops } = (await call(`/itineraries/${plan.id}/stopovers`, {})).body as Stopovers;
    for (const s of stops) for (const x of s.stays) expect(x.onward.arriveAt.slice(0, 10) < returnDate).toBe(true);

    let down = true;
    const recovers = await start(async (q) => { if (down) { down = false; throw new Error('busy'); } return fake()(q); });
    const again = (await recovers('/itineraries', trip('newYork', 'sydney'))).body as Itinerary;
    expect((await recovers(`/itineraries/${again.id}/stopovers`, {})).body.unchecked).toEqual([]);

    const broken = await start(async () => { throw new Error('down'); });
    const other = (await broken('/itineraries', trip('newYork', 'sydney'))).body as Itinerary;
    const answer = (await broken(`/itineraries/${other.id}/stopovers`, {})).body as Stopovers;
    expect(answer.stops).toEqual([]);
    expect(answer.unchecked.length).toBeGreaterThan(0);
  });

  it('is not offered without such a source, for short trips, or with a set arrival time', async () => {
    const plain = await start();
    const plan = (await plain('/itineraries', trip('newYork', 'sydney'))).body as Itinerary;
    expect(plan.stopovers).toBeUndefined();
    expect((await plain(`/itineraries/${plan.id}/stopovers`, {})).status).toBe(404);
    const call = await start(fake());
    expect((await call('/itineraries', trip('newYork', 'washington'))).body.stopovers).toBeUndefined();
    expect((await call('/itineraries', trip('newYork', 'sydney', { arriveBy: '20:00' }))).body.stopovers).toBeUndefined();
  });
});

describe('meeting someone there', () => {
  it('finds a trip that is ready within about half an hour of the other, or waits', async () => {
    const call = await start();
    const plan = (await call('/itineraries', trip('newYork', 'london'))).body as Itinerary;
    const flight = plan.journeys[0]!.segments.find((s) => s.mode === 'flight')!;
    const { status, body } = await call(`/itineraries/${plan.id}/joiners`, { origin: trip('paris', 'london').origin });
    expect(status).toBe(200);
    expect(body.meetPlace.code).toBe(flight.to.code);
    expect(Date.parse(body.meetAt)).toBeGreaterThan(Date.parse(flight.arriveAt));
    expect(Date.parse(body.readyAt) - Date.parse(body.meetAt)).toBeLessThanOrEqual(30 * 60_000);
    expect(Date.parse(body.leavesAt)).toBeLessThan(Date.parse(body.readyAt));
    expect(body.cost.currency).toBe('USD');
  });

  it('says so when nobody can get there', async () => {
    const call = await start();
    const plan = (await call('/itineraries', trip('newYork', 'london'))).body as Itinerary;
    const { status, body } = await call(`/itineraries/${plan.id}/joiners`, { origin: trip('pitcairn', 'london').origin });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.error.message).toContain('Adamstown');
    expect((await call('/itineraries/none/joiners', { origin: trip('paris', 'london').origin })).status).toBe(410);
  });
});
