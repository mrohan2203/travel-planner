/** What a public server needs: seven-day prices, limits, a database and deleting trips. */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Booking, Itinerary, TripRequest, WeekPrices } from '../../shared/types.ts';
import { cheaper, nextStep, risks } from '../../web/src/advice.ts';
import { createApp, type AppDependencies } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { openChecklist } from '../src/booking/checklist.ts';
import { DatabaseStore } from '../src/booking/databaseStore.ts';
import { Store, type TripStore } from '../src/booking/store.ts';
import { FileDatabase } from '../src/database/fileDatabase.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { Counter, LIMITS, visitor } from '../src/limits.ts';
import { createProviders } from '../src/providers/registry.ts';
import type { WeekQuery } from '../src/providers/types.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  vi.restoreAllMocks();
});

async function start(extra: Partial<AppDependencies> = {}, week?: (q: WeekQuery) => Promise<Record<string, { amountMinor: number; currency: string } | null>>) {
  const providers = createProviders({});
  if (week) providers.flight.lowestByDay = week;
  const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'links', ...extra });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return async (method: string, path: string, body?: unknown, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
}
const usd = (amount: number) => ({ amountMinor: amount * 100, currency: 'USD' });

describe('prices over seven days', () => {
  const plan = async (request: TripRequest, week: NonNullable<Parameters<typeof start>[1]> = async ({ dates }) => Object.fromEntries(dates.map((d, i) => [d, usd(300 + i)]))) => {
    const seen: WeekQuery[] = [];
    const call = await start({}, async (q) => { seen.push(q); return week(q); });
    const itinerary = (await call('POST', '/itineraries', request)).body as Itinerary;
    return { call, seen, itinerary, ask: async (body = {}) => call('POST', `/itineraries/${itinerary.id}/week`, body) };
  };

  it('puts the day of the trip in the middle', async () => {
    const { ask, itinerary } = await plan(trip('newYork', 'london'));
    expect(itinerary.weekPrices).toBe(true);
    const { days } = (await ask()).body as WeekPrices;
    expect(days.map((d) => d.departDate)).toEqual([37, 38, 39, 40, 41, 42, 43].map(inDays));
    expect(days[3]!.price).toEqual(usd(303));
  });

  it('is never dearer than a live flight already on offer that day', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const live = { ...plan, journeys: plan.journeys.map(({ flightOptions: _, ...j }) => ({ ...j, segments: j.segments.map((s) => (s.mode === 'flight' ? { ...s, provider: 'Kiwi.com', oneTicket: true, quote: { kind: 'live' as const, note: '' }, fare: usd(200) } : s)) })) };
    const providers = createProviders({});
    const source = Object.assign(providers.flight, { name: 'Kiwi.com', lowestByDay: async ({ dates }: WeekQuery) => Object.fromEntries(dates.map((d) => [d, usd(300)])) });
    const { days } = (await makePlanner({ ...providers, flight: source }).week(live))!;
    expect(days.map((d) => d.price!.amountMinor)).toEqual([30000, 30000, 30000, 20000, 30000, 30000, 30000]);
  });

  it('still shows seven days when the trip is tomorrow, or a week in the past is asked for', async () => {
    const { ask } = await plan(trip('newYork', 'london', { departDate: inDays(1) }));
    for (const body of [{}, { start: inDays(-20) }]) {
      const { days } = (await ask(body)).body as WeekPrices;
      expect(days).toHaveLength(7);
      expect(days[0]!.departDate >= inDays(-1)).toBe(true);
    }
  });

  it('moves both ways of a round trip together, and does not add up a price it only half knows', async () => {
    const back = inDays(47);
    const { ask, seen } = await plan(trip('newYork', 'london', { tripType: 'round-trip', returnDate: back, travellers: { adults: 2, children: 0, infants: 0 } }), async ({ dates }) => (
      dates.includes(back) ? { [dates[0]!]: usd(200), [dates[1]!]: null } : Object.fromEntries(dates.map((d) => [d, usd(300)]))));
    const { days } = (await ask()).body as WeekPrices;
    expect(days[0]).toEqual({ departDate: inDays(37), returnDate: inDays(44), price: usd(500) });
    expect(days[1]!.price).toBeNull();
    expect(days[2]).not.toHaveProperty('price');
    expect(seen.every((q) => q.travellers?.adults === 2)).toBe(true);
  });

  it('is not offered for a trip without flights, with an arrival time, or from a source that cannot do it', async () => {
    const { itinerary, ask } = await plan(trip('newYork', 'washington'));
    expect(itinerary.weekPrices).toBeUndefined();
    expect((await ask()).status).toBe(404);
    expect((await plan(trip('newYork', 'london', { arriveBy: '18:00' }))).itinerary.weekPrices).toBeUndefined();
    expect(((await (await start())('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary).weekPrices).toBeUndefined();
  });
});

describe('limits for each visitor', () => {
  it('counts again after the time is over', () => {
    let now = 0;
    const counter = new Counter(2, 1000, () => now);
    expect([counter.take('a'), counter.take('a'), counter.take('b')]).toEqual([0, 0, 0]);
    now = 400;
    expect(counter.take('a')).toBe(600);
    now = 1000;
    expect(counter.take('a')).toBe(0);
  });

  it('treats one IPv6 network as one visitor', () => {
    expect(visitor('2001:db8:1:2:3:4:5:6')).toBe(visitor('2001:db8:1:2:ffff::1'));
    expect(visitor('2001:db8:1:2::1')).not.toBe(visitor('2001:db8:1:3::1'));
    expect(visitor('::ffff:10.0.0.1')).toBe('::ffff:10.0.0.1');
  });

  it('answers 429 after too many plans, and only believes a proxy it was told about', async () => {
    const flood = async (extra: Partial<AppDependencies>) => {
      const call = await start({ limitRequests: true, ...extra });
      const codes = [];
      for (let i = 0; i <= LIMITS.plan.most; i++) codes.push(await call('POST', '/itineraries', {}, { 'X-Forwarded-For': `10.0.0.${i}` }));
      return codes.at(-1)!;
    };
    const last = await flood({});
    expect([last.status, last.body.error.code, Number(last.headers.get('retry-after')) > 0]).toEqual([429, 'TOO_MANY', true]);
    expect((await flood({ trustProxy: 1 })).status).toBe(400);
  });
});

describe.each([['a JSON file', () => new Store()], ['a database', () => DatabaseStore.open(new FileDatabase(':memory:'))]] as [string, () => TripStore | Promise<TripStore>][])('trips kept in %s', (_name, open) => {
  it('can be booked, read and deleted', async () => {
    const call = await start({ store: await open() });
    const plan = (await call('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
    const booking = (await call('POST', '/bookings', { itineraryId: plan.id })).body as Booking;
    expect((await call('POST', '/bookings', { itineraryId: plan.id })).body.id).toBe(booking.id);
    const step = booking.segments[0]!.segmentId;
    await call('POST', `/bookings/${booking.id}/segments/${step}`, { outcome: 'booked', reference: 'ABC123' });
    expect(((await call('GET', `/bookings/${booking.id}`)).body as Booking).segments[0]!.confirmationId).toBe('ABC123');

    expect((await call('DELETE', `/bookings/${booking.id}`)).status).toBe(200);
    expect((await call('GET', `/bookings/${booking.id}`)).status).toBe(404);
    expect((await call('DELETE', `/bookings/${booking.id}`)).status).toBe(404);
    expect((await call('POST', '/bookings', { itineraryId: plan.id })).status).toBe(410);
  });

  it('are deleted once they have been over for long enough', async () => {
    const store = await open();
    const booking = openChecklist(await planTrip(trip('newYork', 'london')));
    await store.saveBooking(booking);
    const end = Date.parse(booking.itinerary.journeys[0]!.arriveAt);
    expect([await store.deleteEndedBefore(end - 1), (await store.booking(booking.id))?.id]).toEqual([0, booking.id]);
    expect([await store.deleteEndedBefore(end + 1), await store.booking(booking.id)]).toEqual([1, undefined]);
  });
});

it('keeps the first booking when two are asked for at the same moment', async () => {
  const store = await DatabaseStore.open(new FileDatabase(':memory:'));
  // Both requests look before either has saved.
  let looks = 0;
  let bothLooked = () => {};
  const both = new Promise<void>((resolve) => { bothLooked = resolve; });
  const look = store.bookingFor.bind(store);
  store.bookingFor = async (id) => {
    const found = await look(id);
    if (++looks === 2) bothLooked();
    if (looks <= 2) await both;
    return found;
  };
  const call = await start({ store });
  const plan = (await call('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
  const answers = await Promise.all([1, 2].map(() => call('POST', '/bookings', { itineraryId: plan.id })));
  expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
  expect(answers[0]!.body.id).toBe(answers[1]!.body.id);
});

it('undoes the whole of a change to the database when a part of it fails', async () => {
  const db = new FileDatabase(':memory:');
  await db.batch([{ sql: 'CREATE TABLE t (a INTEGER PRIMARY KEY)' }]);
  await expect(db.batch([{ sql: 'INSERT INTO t VALUES (1)' }, { sql: 'INSERT INTO t VALUES (1)' }])).rejects.toThrow();
  expect(await db.all('SELECT * FROM t')).toEqual([]);
});

it('marks a booking that was cut off as one to look at', async () => {
  const store = await DatabaseStore.open(new FileDatabase(':memory:'));
  const booking = { ...openChecklist(await planTrip(trip('newYork', 'london'))), status: 'in_progress' as const };
  await store.saveBooking(booking);
  await store.settleInterrupted();
  expect((await store.booking(booking.id))!.status).toBe('needs_attention');
});

describe('ready answers', () => {
  it('names what saves money, with the change that does it', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const tips = cheaper(plan);
    const cab = plan.journeys[0]!.segments.find((s) => s.mode === 'cab' && s.alternative);
    if (cab) expect(tips.map((t) => t.action)).toContainEqual({ kind: 'switch', segmentId: cab.id, label: expect.stringContaining('Switch to') });
    expect(tips.every((t) => t.title.startsWith('Save') === Boolean(t.action))).toBe(true);
  });

  it('never offers an estimate as a saving on a live price', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const [journey] = plan.journeys;
    const live = { ...plan, journeys: [{ ...journey!, segments: journey!.segments.map((s) => (s.mode === 'flight' ? { ...s, quote: { kind: 'live' as const, note: '' }, fareInDisplayCurrency: usd(9000) } : s)) }] };
    expect(cheaper(live).some((t) => t.action?.kind === 'flight')).toBe(false);
  });

  it('says that estimated prices may not be on sale, and what to type on the site', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const flight = plan.journeys[0]!.segments.find((s) => s.mode === 'flight')!;
    expect(risks(plan).some((t) => t.title.includes('is an estimate'))).toBe(true);
    const [tip] = nextStep({ booking: openChecklist(plan) });
    expect(tip!.facts!.join()).toContain(flight.flights![0]!.number ?? flight.flights![0]!.airline);
    expect(tip!.action).toBeUndefined();
  });
});
