import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Offer, Place } from '../../shared/types.ts';
import { taxiFare, taxiTariffAt } from '../src/data/tariffs.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { LiveExchangeRates } from '../src/providers/live/exchangeRates.ts';
import { GoogleFlightsProvider } from '../src/providers/live/googleFlights.ts';
import { MockExchangeRates } from '../src/providers/mock/exchangeRates.ts';
import { PARTNER_GROUPS } from '../src/data/alliances.ts';
import { EstimatedFlightProvider, findRoutings } from '../src/providers/mock/flight.ts';
import { createProviders } from '../src/providers/registry.ts';
import { inDays, planTrip, trip } from './helpers.ts';

const airport = (code: string): Place => airportPlace(airportByCode(code)!);
const answers = (...bodies: { status?: number; body: unknown }[]) => {
  const mock = vi.fn(async (_url: URL | string) => {
    const { status = 200, body } = bodies[Math.min(mock.mock.calls.length, bodies.length) - 1]!;
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('airlines', () => {
  it('names only airlines that fly the route', () => {
    const airlines = findRoutings('JFK', 'LHR').map((r) => r.airlines.join());
    expect(airlines).toEqual(expect.arrayContaining(['British Airways', 'Virgin Atlantic', 'Delta Air Lines']));
    expect(airlines).not.toContain('Lufthansa');
  });

  it('changes planes when nobody flies direct', () => {
    const routings = findRoutings('NBO', 'EZE');
    expect(routings.length).toBeGreaterThan(0);
    for (const { stops, airlines } of routings) {
      expect(stops.length).toBeGreaterThan(2);
      stops.slice(1).forEach((to, i) => expect(findRoutings(stops[i]!, to).map((r) => r.airlines[0])).toContain(airlines[i]));
    }
  });

  it('joins only airlines that sell each other\'s flights', () => {
    // Dallas Love Field is nearly all Southwest, which has no partner to Chennai.
    for (const [from, to] of [['DAL', 'MAA'], ['DFW', 'MAA'], ['NBO', 'EZE'], ['BHX', 'CNS']] as const) {
      for (const { airlines, separateTickets } of findRoutings(from, to)) {
        const names = [...new Set(airlines)];
        const partners = names.length === 1 || PARTNER_GROUPS.some((group) => names.every((name) => group.has(name)));
        expect(partners, `${from} to ${to} with ${names.join(' and ')}`).toBe(!separateTickets);
        expect(airlines.includes('Southwest Airlines') && names.length > 1 && !separateTickets).toBe(false);
      }
    }
    expect(findRoutings('DFW', 'MAA').some((r) => r.separateTickets)).toBe(false);
  });

  it('labels every fare in a plan with where it came from', async () => {
    const { journeys } = await planTrip(trip('newYork', 'london'));
    const kinds = Object.fromEntries(journeys[0]!.segments.map((s) => [s.mode, s.quote.kind]));
    expect(kinds.flight).toBe('estimate');
    for (const s of journeys[0]!.segments) expect(s.quote.note).not.toBe('');
  });
});

describe('taxi rates', () => {
  const newYork = { lat: 40.7484, lon: -73.9857 };
  it('uses the flat fare between JFK and Manhattan, with surcharges', () => {
    const tariff = taxiTariffAt(newYork)!;
    expect(taxiFare(tariff, 28, 50, newYork, airport('JFK'))).toBeCloseTo(74.75);
    expect(taxiFare(tariff, 28, 50, airport('JFK'), newYork)).toBeCloseTo(76.75);
  });

  it('adds up each band of a metered fare', () => {
    const berlin = { lat: 52.52, lon: 13.405 };
    // 4.30 + 3 km at 2.80 + 4 km at 2.60 + 3 km at 2.10
    expect(taxiFare(taxiTariffAt(berlin)!, 10, 20, berlin, berlin)).toBeCloseTo(29.4);
  });
});

// Shaped like the example in SerpApi's Google Flights documentation.
const london = {
  search_metadata: { google_flights_url: 'https://www.google.com/travel/flights?q=test' },
  best_flights: [{
    flights: [{
      departure_airport: { name: 'John F. Kennedy International Airport', id: 'JFK', time: `${inDays(40)} 18:25` },
      arrival_airport: { name: 'Heathrow Airport', id: 'LHR', time: `${inDays(41)} 06:20` },
      duration: 415, airline: 'British Airways', flight_number: 'BA 178', travel_class: 'Economy',
    }],
    total_duration: 415, price: 412, type: 'One way',
  }],
  other_flights: [{
    flights: [
      {
        departure_airport: { name: 'Newark', id: 'EWR', time: `${inDays(40)} 17:00` },
        arrival_airport: { name: 'Boston', id: 'BOS', time: `${inDays(40)} 18:15` },
        duration: 75, airline: 'JetBlue', flight_number: 'B6 100',
      },
      {
        departure_airport: { name: 'Boston', id: 'BOS', time: `${inDays(40)} 20:15` },
        arrival_airport: { name: 'Heathrow Airport', id: 'LHR', time: `${inDays(41)} 07:15` },
        duration: 360, airline: 'JetBlue', flight_number: 'B6 1620',
      },
    ],
    layovers: [{ name: 'Boston Logan', id: 'BOS', duration: 120 }],
    price: 333,
  }, {
    // Google sometimes lists a flight without a price. It cannot be offered.
    flights: [{
      departure_airport: { name: 'JFK', id: 'JFK', time: `${inDays(40)} 20:00` },
      arrival_airport: { name: 'Heathrow', id: 'LHR', time: `${inDays(41)} 08:00` },
      duration: 420, airline: 'Delta', flight_number: 'DL 1',
    }],
  }],
};
const query = { pairs: ['JFK', 'EWR'].map((c) => ({ from: airport(c), to: airport('LHR') })), departAfter: `${inDays(40)}T12:00:00.000Z` };

describe('live fares', () => {
  const live = () => new GoogleFlightsProvider('secret-key', new EstimatedFlightProvider());

  it('reads airlines, flight numbers, prices and local times', async () => {
    const fetchMock = answers({ body: london });
    const offers = await live().search(query);
    expect(offers.map((o) => [o.serviceName, o.fare.amountMinor, o.from.code])).toEqual([
      ['British Airways BA 178', 41200, 'JFK'], ['JetBlue B6 100, B6 1620', 33300, 'EWR'],
    ]);
    const ba = offers[0]! as Offer;
    expect(ba.quote.kind).toBe('live');
    expect(ba.link?.url).toMatch(/^https:\/\/www\.google\.com/);
    // The clock moves 5 hours between the two cities, or 4 for two weeks in spring.
    expect([415, 475]).toContain((Date.parse(ba.arriveAt) - Date.parse(ba.departAt)) / 60_000);
    expect(offers[1]!.flights!.map((f) => [f.number, f.from.code, f.layoverMin])).toEqual([['B6 100', 'EWR', 120], ['B6 1620', 'BOS', undefined]]);

    const url = fetchMock.mock.calls[0]![0] as URL;
    expect(url.searchParams.get('departure_id')).toBe('EWR,JFK');
    expect(url.searchParams.get('type')).toBe('2');
    expect(url.searchParams.get('outbound_date')).toBe(inDays(40));
  });

  it('asks once for a search it has just made', async () => {
    const fetchMock = answers({ body: london });
    const provider = live();
    await provider.search(query);
    await provider.search(query);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tries the next day when nothing is left', async () => {
    const fetchMock = answers({ body: { error: "Google Flights hasn't returned any results for this query." } }, { body: london });
    expect(await live().search(query)).toHaveLength(2);
    expect((fetchMock.mock.calls[1]![0] as URL).searchParams.get('outbound_date')).toBe(inDays(41));
  });

  it('falls back to labelled estimates, and never logs the key', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers({ status: 401, body: { error: 'Invalid API key.' } });
    const offers = await live().search(query);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.quote.kind === 'estimate' && o.quote.note.startsWith('Live fares could not be loaded.'))).toBe(true);
    expect(log.mock.calls.flat().join()).toContain('Invalid API key');
    expect(log.mock.calls.flat().join()).not.toContain('secret-key');
  });

  it('needs the key', () => {
    expect(createProviders({}).flight.live).toBe(false);
    expect(createProviders({ SERPAPI_API_KEY: 'x', FLIGHT_PROVIDER: 'google' }).flight.live).toBe(true);
    expect(() => createProviders({ FLIGHT_PROVIDER: 'google' })).toThrow('SERPAPI_API_KEY');
  });
});

describe('exchange rates', () => {
  it('uses the second source when the first is down, then the saved rates', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const second = { rates: { USD: 1, EUR: 0.9 }, time_last_update_unix: Date.parse('2026-12-24') / 1000 };
    const fetchMock = answers({ status: 503, body: {} }, { body: second }, { status: 503, body: {} });
    const provider = new LiveExchangeRates(new MockExchangeRates());
    const table = await provider.rates();
    expect(table.rates.EUR).toBe(0.9);
    expect(table.rates.INR).toBeGreaterThan(0);
    expect(table.note).toContain('2026-12-24');
    await provider.rates();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await new LiveExchangeRates(new MockExchangeRates()).rates()).note).toContain('Approximate');
  });
});
