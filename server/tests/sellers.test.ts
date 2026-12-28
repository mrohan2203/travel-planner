import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Itinerary, Offer } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { flightsIn } from '../src/booking/sellers.ts';
import { Store } from '../src/booking/store.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { SerpApiAirlinePrices, type AirlinePriceSource } from '../src/providers/live/airlinePrices.ts';
import { DuffelAirlinePrices } from '../src/providers/live/duffelPrices.ts';
import { FirstAirlinePrice } from '../src/providers/live/airlinePrices.ts';
import { createAirlinePrices, createProviders } from '../src/providers/registry.ts';
import { inDays, makePlanner, trip } from './helpers.ts';

const day = inDays(40);
const [from, to] = ['JFK', 'LHR'].map((code) => airportPlace(airportByCode(code)!)) as [Offer['from'], Offer['to']];
const flight = (number: string, airline: string, usd: number, hour: number): Offer => ({
  offerId: `flight:${number}`, provider: 'Kiwi.com', mode: 'flight', serviceKey: number, serviceName: `${airline} ${number}`, from, to,
  departAt: `${day}T${hour}:00:00.000Z`, arriveAt: new Date(Date.parse(`${day}T${hour}:00:00Z`) + (hour - 11) * 3_600_000).toISOString(), distanceKm: 5500,
  fare: { amountMinor: usd * 100, currency: 'USD' }, quote: { kind: 'live', note: '' }, link: { url: 'https://kiwi.com/u/x', label: '' },
  flights: [{ airline, number, from: { code: 'JFK', name: '' }, to: { code: 'LHR', name: '' }, departLocal: `${day}T18:00`, arriveLocal: '', durationMin: 420 }],
});
const virgin = flight('VS 4', 'Virgin Atlantic', 500, 18);
const british = flight('BA 112', 'British Airways', 450, 20);

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The app with two flights on offer, and the plan it makes. */
async function start(airlinePrices?: AirlinePriceSource) {
  const providers = createProviders({});
  providers.flight.search = async () => [virgin, british];
  const app = createApp({
    geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store: new Store(),
    mockProviders: true, liveFlights: 'Kiwi.com', airlinePrices, bookingMode: 'links',
  });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const post = async (path: string, body: unknown = {}) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const plan = (await post('/itineraries', trip('newYork', 'london'))).body as Itinerary;
  const change = (offer: Offer, body: unknown) => post(`/itineraries/${plan.id}/flights/${encodeURIComponent(offer.offerId)}`, body);
  return { post, plan, change };
}
const find = (i: Itinerary, offer: Offer) => flightsIn(i).find((s) => s.offerId === offer.offerId)!;
const optionWith = (i: Itinerary, offer: Offer) => i.journeys[0]!.flightOptions!.find((o) => o.segments.some((s) => s.offerId === offer.offerId))!;
const adds = (i: Itinerary) => i.journeys[0]!.segments.reduce((total, s) => total + s.fareInDisplayCurrency.amountMinor, 0) === i.totalFare.amountMinor;

describe('comparing with the airline', () => {
  it('uses the price the traveller entered, in the total and on the way to booking', async () => {
    const { post, plan: made, change } = await start();
    const plan = (await post(`/itineraries/${made.id}/switch`, { flightOptionId: optionWith(made, virgin).id })).body as Itinerary;
    expect(find(plan, virgin).sellers).toBeUndefined();

    const { body } = await change(virgin, { price: { amount: 400, currency: 'USD' } });
    const entered = find(body, virgin);
    expect(entered).toMatchObject({ fare: { amountMinor: 40000 }, quote: { kind: 'entered' } });
    expect(entered.sellers!.map((s) => [s.site, s.fare.amountMinor])).toEqual([['Kiwi.com', 50000], ['Virgin Atlantic', 40000]]);
    expect([body.totalFare.amountMinor - plan.totalFare.amountMinor, adds(body)]).toEqual([-10000, true]);
    expect([optionWith(body, virgin), optionWith(body, british)].map((o) => o.labels.includes('cheapest'))).toEqual([true, false]);

    const kiwi = (await change(virgin, { site: 'Kiwi.com' })).body as Itinerary;
    expect(kiwi.totalFare).toEqual(plan.totalFare);
    expect(kiwi.flightLinks![virgin.offerId]!.map((l) => l.site)).toEqual(['Kiwi.com', 'Virgin Atlantic']);
    const removed = (await change(virgin, { price: null })).body as Itinerary;
    expect(find(removed, virgin).sellers).toHaveLength(1);

    const booking = (await post('/bookings', { itineraryId: plan.id })).body;
    const step = booking.segments.find((s: { segmentId: string }) => s.segmentId === find(plan, virgin).id);
    expect(step.links[0].site).toBe('Kiwi.com');
    expect((await change(virgin, { site: 'Virgin Atlantic' })).status).toBe(409);
  });

  it('keeps the total on the site the traveller will book on', async () => {
    const { change } = await start();
    // British Airways has no link that carries the trip, so Kiwi.com comes first until the traveller says otherwise.
    const compared = (await change(british, { price: { amount: 300, currency: 'GBP' } })).body as Itinerary;
    expect(find(compared, british).fare).toEqual(british.fare);
    const chosen = find((await change(british, { site: 'British Airways' })).body, british);
    expect(chosen.fare).toEqual({ amountMinor: 30000, currency: 'GBP' });
    expect(chosen.fareInDisplayCurrency.currency).toBe('USD');
  });

  it('refuses a price that makes no sense, or a site that does not sell the flight', async () => {
    const { change } = await start();
    expect((await change(virgin, { price: { amount: 0, currency: 'USD' } })).status).toBe(400);
    expect((await change(virgin, { site: 'Elsewhere' })).status).toBe(404);
    expect((await change({ ...virgin, offerId: 'none' }, { price: null })).status).toBe(404);
  });

  it('looks prices up by itself, and says when it could not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { post, plan } = await start({
      check: async (o) => {
        if (o.offerId === british.offerId) throw new Error('SerpApi could not be reached.');
        return { site: 'Virgin Atlantic', fare: { amountMinor: 52000, currency: 'USD' }, quote: { kind: 'live', note: '' }, includes: 'Economy Light' };
      },
    });
    const { body } = await post(`/itineraries/${plan.id}/airline-prices`);
    expect(find(body, virgin).sellers![1]).toMatchObject({ fareInDisplayCurrency: { amountMinor: 52000 }, includes: 'Economy Light' });
    expect(find(body, british)).toMatchObject({ fare: british.fare, airlineCheck: expect.stringContaining('could not be checked') });
    expect(find(body, british).sellers).toBeUndefined();
    expect((await (await start()).post(`/itineraries/${plan.id}/airline-prices`)).status).not.toBe(200);
  });
});

// Shaped like the examples at https://serpapi.com/google-flights-booking-options
describe('airline prices from SerpApi', () => {
  const answer = (body: unknown, status = 200) => {
    const mock = vi.fn(async (_url: URL) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const option = (book_with: string, price: number, extra = {}) => ({ together: { book_with, price, airline: true, ...extra } });

  it("takes the airline's cheapest ticket for exactly these flights, not an agency's", async () => {
    const mock = answer({ booking_options: [
      { together: { book_with: 'Some Agency', price: 200 } }, option('Delta', 210), option('Virgin Atlantic Airways', 480),
      option('Virgin Atlantic Airways', 430, { option_title: 'Economy Light', baggage_prices: ['1 free carry-on'] }), { separate_tickets: true },
    ] });
    expect(await new SerpApiAirlinePrices('k').check(virgin)).toMatchObject({
      site: 'Virgin Atlantic', fare: { amountMinor: 43000, currency: 'USD' }, quote: { kind: 'live' }, includes: 'Economy Light, 1 free carry-on',
    });
    const asked = mock.mock.calls[0]![0].searchParams;
    expect(JSON.parse(asked.get('selected_flights_json')!)).toEqual({ outbound: [{ flight_number: 'VS4', departure_id: 'JFK', arrival_id: 'LHR', date: day }] });
    expect([asked.get('type'), asked.get('currency')]).toEqual(['2', 'USD']);
  });

  it('finds nothing when only others sell it, and never shows the key', async () => {
    answer({ booking_options: [option('Delta', 210)] });
    expect(await new SerpApiAirlinePrices('k').check(virgin)).toBeUndefined();
    answer({ error: 'Invalid API key.' }, 401);
    const failure = await new SerpApiAirlinePrices('secret-key').check(virgin).catch((e: Error) => e.message);
    expect(failure).toContain('Invalid API key');
    expect(failure).not.toContain('secret-key');
    expect([createAirlinePrices({}), createAirlinePrices({ SERPAPI_API_KEY: 'x' })?.constructor]).toEqual([undefined, SerpApiAirlinePrices]);
  });
});

describe('airline prices from Duffel', () => {
  // Shaped like the answers in Duffel's own type definitions.
  const offer = (amount: string, extra: object = {}, number = '0004') => ({
    total_amount: amount, total_currency: 'GBP', live_mode: true, owner: { name: 'Virgin Atlantic Airways', iata_code: 'VS' },
    conditions: { refund_before_departure: { allowed: false, penalty_amount: null, penalty_currency: null }, change_before_departure: { allowed: true, penalty_amount: '75.00', penalty_currency: 'GBP' } },
    slices: [{ fare_brand_name: 'Economy Light', segments: [{
      marketing_carrier: { iata_code: 'VS', name: 'Virgin Atlantic Airways' }, marketing_carrier_flight_number: number, departing_at: `${day}T18:00:00`,
      passengers: [{ baggages: [{ type: 'carry_on', quantity: 1 }] }],
    }] }], ...extra,
  });
  const answer = (offers: object[], status = 201) => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: { offers } }), { status }));
    vi.stubGlobal('fetch', mock);
    return mock;
  };

  it("takes the airline's lowest fare for exactly these flights, with its rules", async () => {
    const mock = answer([offer('420.10'), offer('399.50'), offer('90.00', {}, '11'), offer('80.00', { owner: { name: 'Delta Air Lines' } }), { total_amount: 'free' }]);
    const source = new DuffelAirlinePrices('secret');
    expect(await source.check(virgin, { adults: 1, children: 1, infants: 0 })).toMatchObject({
      site: 'Virgin Atlantic', fare: { amountMinor: 39950, currency: 'GBP' }, quote: { kind: 'live' }, includes: 'Economy Light, 1 cabin and no checked bag each, no refunds, change fee 75.00 GBP',
    });
    expect(JSON.parse(mock.mock.calls[0]![1].body as string).data).toEqual({
      slices: [{ origin: 'JFK', destination: 'LHR', departure_date: day }], passengers: [{ type: 'adult' }, { age: 8 }], cabin_class: 'economy', max_connections: 0,
    });
    // One search serves every flight on the route that day.
    expect(await source.check(british, { adults: 1, children: 1, infants: 0 })).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('never passes a test price off as a real one, and keeps the token out of errors', async () => {
    answer([offer('400.00', { live_mode: false })]);
    await expect(new DuffelAirlinePrices('secret').check(virgin)).rejects.toThrow('test token');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ errors: [{ title: 'Access token not found' }] }), { status: 401 })));
    const message = await new DuffelAirlinePrices('secret').check(virgin).catch((e: Error) => e.message);
    expect(message).toBe('Duffel answered 401: Access token not found.');
  });

  it('asks the next source when the first has no price', async () => {
    const none: AirlinePriceSource = { check: async () => undefined };
    const broken: AirlinePriceSource = { check: async () => { throw new Error('down'); } };
    const price = { site: 'Virgin Atlantic', fare: { amountMinor: 1, currency: 'USD' }, quote: { kind: 'live' as const, note: '' } };
    expect(await new FirstAirlinePrice([broken, none, { check: async () => price }]).check(virgin)).toEqual(price);
    await expect(new FirstAirlinePrice([broken, none]).check(virgin)).rejects.toThrow('down');
    expect(await new FirstAirlinePrice([none, none]).check(virgin)).toBeUndefined();
    expect([createAirlinePrices({ DUFFEL_ACCESS_TOKEN: 'x' })?.constructor, createAirlinePrices({ DUFFEL_ACCESS_TOKEN: 'x', SERPAPI_API_KEY: 'y' })?.constructor]).toEqual([DuffelAirlinePrices, FirstAirlinePrice]);
  });
});

it("looks the airline's price up again when the flight is booked there", async () => {
  let usd = 400;
  const fresh: (boolean | undefined)[] = [];
  const { post, plan, change } = await start({ check: async (o, _party, options) => {
    fresh.push(options?.fresh);
    return o.offerId === virgin.offerId ? { site: 'Virgin Atlantic', fare: { amountMinor: usd * 100, currency: 'USD' }, quote: { kind: 'live', note: `Seen at ${usd}` } } : undefined;
  } });
  await post(`/itineraries/${plan.id}/switch`, { flightOptionId: optionWith(plan, virgin).id });
  await post(`/itineraries/${plan.id}/airline-prices`);
  const chosen = (await change(virgin, { site: 'Virgin Atlantic' })).body as Itinerary;
  expect(find(chosen, virgin).fare.amountMinor).toBe(40000);
  const booking = (await post('/bookings', { itineraryId: plan.id })).body;
  const flightStep = booking.segments[0].segmentId;
  usd = 430;
  const checked = (await post(`/bookings/${booking.id}/segments/${flightStep}/price`)).body;
  expect(fresh.at(-1)).toBe(true);
  expect(checked.segments[0].priceCheck).toMatchObject({ result: 'changed', was: { amountMinor: 40000 } });
  const now = find(checked.itinerary, virgin);
  expect([now.fare.amountMinor, now.sellers!.map((s) => s.fare.amountMinor)]).toEqual([43000, [50000, 43000]]);
});
