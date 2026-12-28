/** Faults found by planning thousands of trips of every kind, one test for each. */
import { describe, expect, it } from 'vitest';
import type { GeocodeResult, Itinerary, Offer, TripRequest } from '../../shared/types.ts';
import { sellTogether } from '../src/data/alliances.ts';
import { airportAt, airportByCode, airportPlace, allRoutes, routesFrom, townWithin } from '../src/data/world.ts';
import { findPlaces, normalize, OTHER_NAMES } from '../src/geocoding/places.ts';
import { switchSegment } from '../src/planner/journeys.ts';
import { chooseFlights } from '../src/planner/flightChoice.ts';
import { EstimatedFlightProvider, findRoutings } from '../src/providers/mock/flight.ts';
import { chooseModes, type LegContext } from '../src/rules/modeRules.ts';
import { DEFAULT_MODE_THRESHOLDS } from '../src/rules/thresholds.ts';
import { distanceKm } from '../src/util/geo.ts';
import { inDays, planTrip, trip } from './helpers.ts';

const place = (label: string, lat: number, lon: number, countryCode: string) => ({ label, lat, lon, countryCode });
const find = (text: string): GeocodeResult => findPlaces(text, 1)[0]!;
const plan = (origin: TripRequest['origin'], destination: TripRequest['destination'], extra: Partial<TripRequest> = {}) =>
  planTrip(trip('newYork', 'london', { origin, destination, ...extra }));
const modes = (i: Itinerary, j = 0) => i.journeys[j]!.segments.map((s) => s.mode);
const at = (iso: string) => Date.parse(iso);

describe('places that only a short flight links', () => {
  it.each([
    ['Helsinki to Tallinn', place('Senate Square', 60.1695, 24.9525, 'FI'), place('Old Town', 59.437, 24.7454, 'EE')],
    ['Dar es Salaam to Zanzibar', place('Dar es Salaam', -6.8161, 39.2804, 'TZ'), place('Stone Town', -6.1622, 39.1921, 'TZ')],
    ['Bali to Lombok', place('Ubud', -8.5069, 115.2625, 'ID'), place('Mataram', -8.5833, 116.1167, 'ID')],
  ])('flies direct from %s', async (_name, from, to) => {
    const trip = await plan(from, to);
    expect(modes(trip)[1]).toBe('flight');
    expect(trip.journeys[0]!.segments[1]!.flights).toHaveLength(1);
  });

  it('mentions ferries when nothing crosses the water', async () => {
    await expect(plan(place('Main Street', 36.1408, -5.3536, 'GI'), place('Tangier', 35.7595, -5.834, 'MA'))).rejects.toThrow(/does not include ferries/);
  });
});

describe('closed borders', () => {
  it('does not drive from India to Pakistan', async () => {
    await expect(plan(place('Golden Temple', 31.62, 74.8765, 'IN'), place('Lahore Fort', 31.588, 74.315, 'PK'))).rejects.toThrow(/border between India and Pakistan is closed/);
  });
  it('does not send a traveller in Kyiv to an airport in Belarus', async () => {
    await expect(plan(place('Maidan', 50.4501, 30.5234, 'UA'), place('Reichstag', 52.5186, 13.3762, 'DE'))).rejects.toThrow(/no airport can be reached/);
  });
});

describe('an airport as the start or end', () => {
  it('uses that airport and no other, and flies on a medium trip', async () => {
    const trip = await plan(find('CDG'), find('LHR'));
    expect(trip.journeys[0]!.segments).toHaveLength(1);
    for (const { segments: [flight] } of trip.journeys[0]!.flightOptions ?? [trip.journeys[0]!]) expect([flight!.from.code, flight!.to.code]).toEqual(['CDG', 'LHR']);
  });
  it('charges the airport fare into the city', async () => {
    const [ride] = (await plan(find('JFK'), place('350 5th Avenue', 40.7484, -73.9857, 'US'))).journeys[0]!.segments;
    expect(ride).toMatchObject({ mode: 'transit', fare: { amountMinor: 1175, currency: 'USD' } });
    expect(ride!.alternative!.fare.amountMinor).toBe(7675);
  });
  it('knows an airport only by its exact point', () => {
    expect(airportAt(find('JFK'))?.code).toBe('JFK');
    expect(airportAt({ lat: 40.7484, lon: -73.9857 })).toBeUndefined();
  });
});

describe('small towns', () => {
  it('has cabs in a town of 65,000 people', async () => {
    const town = place('Ponferrada', 42.5466, -6.5962, 'ES');
    expect(modes(await plan(town, { ...town, label: 'Outside town', lat: 42.6 }))).toEqual(['cab']);
    expect(townWithin({ lat: 0, lon: -30 }, 50)).toBe(false);
  });
  it('looks further when the nearest airport leads nowhere', async () => {
    const trip = await plan(find('Caçapava'), find('Ovalle'));
    expect(modes(trip)).toEqual(['flight']);
    expect(trip.journeys[0]!.notices.join()).toMatch(/has no airport nearby that suits this trip/);
  });
});

describe('waiting for transit', () => {
  const leg = (extra: Partial<LegContext>): LegContext => ({
    distanceKm: 450, scope: 'door-to-door', availability: {
      walk: { available: true }, cab: { available: true }, train: { available: false }, flight: { available: false }, transit: { available: true, reason: 'closed', waitMin: 300 },
    }, ...extra,
  });
  it('accepts a long wait when nothing else can make the trip', () => {
    expect(chooseModes(leg({}), DEFAULT_MODE_THRESHOLDS).ranked.map((r) => r.mode)).toEqual(['transit']);
    expect(chooseModes(leg({ distanceKm: 30 }), DEFAULT_MODE_THRESHOLDS).ranked[0]!.mode).toBe('cab');
  });
  it('takes a cab when the last service leaves just before the traveller is ready', async () => {
    const paris = [place('Eiffel Tower', 48.8584, 2.2945, 'FR'), place('Montreuil', 48.8638, 2.4485, 'FR')] as const;
    // Service is assumed to end at 23:45, and the next one after 23:43 would be at 23:50.
    expect(modes(await plan(...paris, { earliestTime: '23:43' }))).toEqual(['cab']);
    expect(modes(await plan(...paris, { earliestTime: '23:20' }))).toEqual(['transit']);
  });
});

describe('a round trip on one day', () => {
  it('leaves two hours at the destination whichever way each hop is made', async () => {
    const [from, to] = [place('Cologne', 50.953, 6.9689, 'DE'), place('Gothenburg', 57.7189, 11.9835, 'SE')];
    const trip = await plan(from, to, { tripType: 'round-trip', earliestTime: '05:00', departDate: inDays(210), returnDate: inDays(210) });
    const ends = (i: Itinerary, j: number) => (i.journeys[j]!.flightOptions ?? [i.journeys[j]!]).flatMap(({ segments }) => {
      const s = segments.at(j ? 0 : -1)!;
      return [s, s.alternative ?? s].map((o) => at(j ? o.departAt : o.arriveAt));
    });
    expect(Math.min(...ends(trip, 1)) - Math.max(...ends(trip, 0))).toBeGreaterThanOrEqual(120 * 60_000);
    const first = trip.journeys[1]!.segments[0]!;
    if (first.alternative) expect(switchSegment(trip, first.id)).toBeDefined();
  });
});

describe('estimated flights', () => {
  const search = (from: string, to: string, hour = '08:00') => new EstimatedFlightProvider().search({
    pairs: [{ from: airportPlace(airportByCode(from)!), to: airportPlace(airportByCode(to)!) }], departAfter: `${inDays(40)}T${hour}:00Z`,
  });
  it('changes planes on days when the direct flight does not run', async () => {
    for (let day = 40; day < 47; day++) {
      const pairs = [{ from: airportPlace(airportByCode('NBO')!), to: airportPlace(airportByCode('CPT')!) }];
      expect((await new EstimatedFlightProvider().search({ pairs, departAfter: `${inDays(day)}T05:00:00Z` })).length).toBeGreaterThan(0);
    }
  });
  it('leaves time to collect bags between airlines that do not sell each other\'s flights', async () => {
    for (const { flights } of [...await search('YUL', 'YFB'), ...await search('NBO', 'EZE')]) {
      flights!.forEach((leg, i) => { if (flights![i + 1] && !sellTogether(leg.airline, flights![i + 1]!.airline)) expect(leg.layoverMin).toBeGreaterThanOrEqual(120); });
    }
  });
  it('does not fly to Turkey between Leipzig and Paris when there is a shorter way', () => {
    const km = (stops: string[]) => stops.slice(1).reduce((n, to, i) => n + distanceKm(airportByCode(stops[i]!)!, airportByCode(to)!), 0);
    for (const { stops } of findRoutings('LEJ', 'CDG')) expect(km(stops)).toBeLessThan(2 * km(['LEJ', 'CDG']) + 500);
  });
  it('has no impossible routes', () => {
    expect(routesFrom('LOS').BIA).toBeUndefined();
    for (const [from, list] of Object.entries(allRoutes())) {
      for (const [to, [minutes]] of Object.entries(list)) {
        const [a, b] = [airportByCode(from), airportByCode(to)];
        if (a && b) expect(distanceKm(a, b) / (minutes / 60), `${from} to ${to}`).toBeLessThan(1101);
      }
    }
  });
  it('leaves out a flight that another beats on every count', () => {
    const [from, to] = ['JFK', 'LHR'].map((code) => airportPlace(airportByCode(code)!)) as [Offer['from'], Offer['to']];
    const flight = (id: string, usd: number, leaves: string, lands: string) => ({ usd, score: usd, offer: {
      offerId: id, from, to, departAt: `${inDays(40)}T${leaves}:00Z`, arriveAt: `${inDays(40)}T${lands}:00Z`, quote: { kind: 'live', note: '' }, flights: [{ airline: id, from: { code: 'JFK' }, to: { code: 'LHR' }, departLocal: leaves }],
    } as unknown as Offer });
    expect(chooseFlights([flight('good', 400, '12:00', '19:00'), flight('worse', 450, '11:00', '20:00'), flight('late', 500, '14:00', '21:00')]).map((p) => p.candidate.offer.offerId)).toEqual(['good', 'late']);
  });
});

describe('finding a place by name', () => {
  it('knows every other name in its list', () => {
    for (const [country, listed, ...typed] of OTHER_NAMES) {
      for (const name of typed) expect([normalize(find(name).label), find(name).countryCode], name).toEqual([listed, country]);
    }
  });
  it.each([
    ['Bruges', 'Brugge', 'BE'], ['Cologne', 'Köln', 'DE'], ['Gothenburg', 'Göteborg', 'SE'], ['Wroclaw', 'Wrocław', 'PL'], ['Tromso', 'Tromsø', 'NO'],
    ['Washington DC', 'Washington, D.C.', 'US'], ['Dallas TX', 'Dallas', 'US'], ['London UK', 'London', 'GB'], ['London Ontario', 'London', 'CA'], ['Venice', 'Venice', 'IT'],
  ])('finds %s', (typed, label, countryCode) => expect(find(typed)).toMatchObject({ label, countryCode, city: true }));
  it.each(['MAA', 'ORD', 'SIN', 'lhr', 'MAN airport'])('finds the airport with the code %s', (code) => expect(find(code).label).toContain(`(${code.slice(0, 3).toUpperCase()})`));
  it('does not name a wrong province in Vietnam', () => expect(find('Hanoi').detail).toBe('Vietnam'));
});
