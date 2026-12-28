import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Booking, Itinerary } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent, segmentsOf } from '../src/booking/bookingAgent.ts';
import { Store } from '../src/booking/store.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { FailureSwitch } from '../src/providers/mock/support.ts';
import { createProviders } from '../src/providers/registry.ts';
import { makePlanner, trip } from './helpers.ts';

let server: Server;
let base: string;

beforeAll(async () => {
  const failures = new FailureSwitch();
  const providers = createProviders({}, { failures });
  const app = createApp({
    geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers),
    agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'simulate', failures,
  });
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(() => void server.close());

const post = async (path: string, body: unknown = {}) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const finished = async (id: string): Promise<Booking> => {
  for (;;) {
    const booking = (await (await fetch(`${base}/bookings/${id}`)).json()) as Booking;
    if (booking.status !== 'in_progress') return booking;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const traveler = { name: 'Test Traveller', email: 'test@example.com' };

describe('API', () => {
  it('finds addresses and accepts raw coordinates', async () => {
    const search = async (q: string) => (await (await fetch(`${base}/geocode?q=${encodeURIComponent(q)}`)).json()).results;
    expect((await search('downing street'))[0]).toMatchObject({ label: '10 Downing Street', countryCode: 'GB' });
    expect((await search('48.8584, 2.2945'))[0]).toMatchObject({ lat: 48.8584, lon: 2.2945, countryCode: 'FR' });
  });

  it('answers a request it cannot read with a client error, and keeps answers out of caches', async () => {
    const large = await post('/itineraries', { origin: 'x'.repeat(60_000) });
    expect(large).toMatchObject({ status: 413, body: { error: { code: 'TOO_LARGE' } } });
    expect((await fetch(`${base}/bookings/%E0%A4%A`)).status).toBe(400);
    const health = await fetch(`${base}/health`);
    expect([health.status, health.headers.get('cache-control'), health.headers.get('x-powered-by')]).toEqual([200, 'no-store', null]);
  });

  it('says where airports are, and skips codes it does not know', async () => {
    const found = await (await fetch(`${base}/airports?codes=LHR,QQQ`)).json();
    expect(Object.keys(found)).toEqual(['LHR']);
    expect(found.LHR.lat).toBeCloseTo(51.47, 1);
    expect((await fetch(`${base}/airports?codes=nope`)).status).toBe(400);
  });

  it('plans, fails, rolls back, re-plans and books', async () => {
    const planned = (await post('/itineraries', trip('newYork', 'london'))).body as Itinerary;
    const last = segmentsOf(planned).at(-1)!;
    const started = await post('/bookings', { itineraryId: planned.id, traveler, simulateFailureSegmentId: last.id });
    expect(started.status).toBe(202);
    const failed = await finished(started.body.id);
    expect(failed).toMatchObject({ status: 'rolled_back', failure: { segmentId: last.id } });

    const replanned = (await post(`/bookings/${failed.id}/replan`)).body as Itinerary;
    expect(replanned.avoidedServices).toEqual([last.serviceKey]);
    const second = await finished((await post('/bookings', { itineraryId: replanned.id, traveler })).body.id);
    expect(second.status).toBe('confirmed');
    expect(second.totalFare).toEqual(replanned.totalFare);
  });

  it('changes to another of the flights offered and books that one', async () => {
    const { body: planned } = await post('/itineraries', trip('newYork', 'london'));
    const { flightOptions, flightOptionId } = planned.journeys[0];
    const other = flightOptions.find((o: { id: string }) => o.id !== flightOptionId);
    const changed = await post(`/itineraries/${planned.id}/switch`, { flightOptionId: other.id });
    expect(changed).toMatchObject({ status: 200, body: { id: planned.id, journeys: [{ flightOptionId: other.id }] } });
    const flightIn = (segments: { mode: string }[]) => segments.find((s) => s.mode === 'flight');
    const { body: booking } = await post('/bookings', { itineraryId: planned.id, traveler });
    expect(flightIn(booking.itinerary.journeys[0].segments)).toMatchObject({ serviceKey: (flightIn(other.segments) as { serviceKey?: string }).serviceKey });
    expect((await post(`/itineraries/${planned.id}/switch`, { flightOptionId })).status).toBe(409);
  });

  it('switches transit to a cab, books it, and then allows no more changes', async () => {
    const planned = (await post('/itineraries', trip('newYork', 'brooklyn'))).body as Itinerary;
    const segmentId = segmentsOf(planned)[0]!.id;
    const switched = await post(`/itineraries/${planned.id}/switch`, { segmentId });
    expect(switched).toMatchObject({ status: 200, body: { id: planned.id, journeys: [{ segments: [{ mode: 'cab' }] }] } });
    const booking = await finished((await post('/bookings', { itineraryId: planned.id, traveler })).body.id);
    expect(booking.totalFare).toEqual(switched.body.totalFare);
    expect((await post(`/itineraries/${planned.id}/switch`, { segmentId })).status).toBe(409);
    expect((await post('/itineraries/none/switch', { segmentId })).status).toBe(410);
  });

  it('keeps a simulated failure to the one booking it was asked for', async () => {
    const book = async (simulate: boolean) => {
      const planned = (await post('/itineraries', trip('newYork', 'brooklyn'))).body as Itinerary;
      const simulateFailureSegmentId = simulate ? segmentsOf(planned)[0]!.id : undefined;
      return finished((await post('/bookings', { itineraryId: planned.id, traveler, simulateFailureSegmentId })).body.id);
    };
    expect((await book(true)).status).toBe('rolled_back');
    expect((await book(false)).status).toBe('confirmed');
  });

  it('never books the same itinerary twice', async () => {
    const { body } = await post('/itineraries', trip('newYork', 'brooklyn'));
    const [a, b] = await Promise.all([1, 2].map(() => post('/bookings', { itineraryId: body.id, traveler })));
    expect(a!.body.id).toBe(b!.body.id);
  });

  it('names the field that is wrong', async () => {
    const past = await post('/itineraries', trip('newYork', 'london', { departDate: '2020-01-01' }));
    expect(past).toMatchObject({ status: 422, body: { error: { field: 'departDate' } } });
    const { body } = await post('/itineraries', trip('newYork', 'brooklyn'));
    const email = await post('/bookings', { itineraryId: body.id, traveler: { name: 'A', email: 'nope' } });
    expect(email).toMatchObject({ status: 400, body: { error: { field: 'traveler.email' } } });
  });
});
