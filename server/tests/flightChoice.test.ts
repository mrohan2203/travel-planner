import { describe, expect, it } from 'vitest';
import type { Itinerary, Offer } from '../../shared/types.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { chooseFlights } from '../src/planner/flightChoice.ts';
import { chooseFlight, repeatFlights, switchSegment } from '../src/planner/journeys.ts';
import { createProviders } from '../src/providers/registry.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const at = (iso: string) => Date.parse(iso);
const [from, to] = ['JFK', 'LHR'].map((code) => airportPlace(airportByCode(code)!)) as [Offer['from'], Offer['to']];
const day = inDays(40);

/** A flight that leaves JFK at an hour in UTC, lasts some hours and has some stops. */
function flight(name: string, usd: number, departHour: number, hours: number, stops: number, kind: Offer['quote']['kind'] = 'live'): Offer {
  const departAt = new Date(at(`${day}T00:00:00Z`) + departHour * 3_600_000).toISOString();
  return {
    offerId: name, provider: 'Test', mode: 'flight', serviceKey: name, serviceName: name, from, to, departAt,
    arriveAt: new Date(at(departAt) + hours * 3_600_000).toISOString(), distanceKm: 5500,
    fare: { amountMinor: usd * 100, currency: 'USD' }, quote: { kind, note: '' },
    flights: Array.from({ length: stops + 1 }, (_, i) => ({
      airline: name, from: { code: i ? 'KEF' : 'JFK', name: '' }, to: { code: 'LHR', name: '' }, departLocal: `${departAt}${i}`, arriveLocal: '', durationMin: 60,
    })),
  };
}
const picks = (...offers: Offer[]) =>
  chooseFlights(offers.map((offer, score) => ({ offer, usd: offer.fare.amountMinor / 100, score }))).map(({ candidate, labels }) => [candidate.offer.offerId, ...labels]);

describe('choosing which flights to offer', () => {
  it('offers the cheapest, the fastest and the one with the fewest stops, best first', () => {
    expect(picks(flight('all-round', 500, 15, 13, 2), flight('few', 800, 16, 14, 1), flight('fast', 900, 17, 10, 2), flight('cheap', 300, 18, 30, 2)))
      .toEqual([['few', 'fewest-stops'], ['fast', 'fastest'], ['cheap', 'cheapest']]);
  });

  it('shows a flight that wins twice once, and fills up with other times of day', () => {
    expect(picks(flight('direct', 500, 18, 7, 0), flight('same-time', 510, 18, 8, 0), flight('early', 520, 14, 7.5, 0), flight('cheap', 300, 19, 15, 1)))
      .toEqual([['direct', 'fastest', 'fewest-stops'], ['early', 'fewest-stops'], ['cheap', 'cheapest']]);
    expect(picks(flight('best', 300, 18, 7, 0), flight('early', 400, 14, 8, 0), flight('late', 500, 20, 8, 0)))
      .toEqual([['best', 'cheapest', 'fastest'], ['early', 'leaves-earlier'], ['late', 'leaves-later']]);
  });

  it('leaves out a short change between separate tickets, unless there is nothing else', () => {
    const change = (offer: Offer, layoverMin: number, oneTicket: boolean): Offer => ({
      ...offer, oneTicket, flights: offer.flights!.map((leg, i) => ({ ...leg, airline: `${offer.offerId}${i}`, ...(i ? {} : { layoverMin }) })),
    });
    const [risky, longer, through] = [change(flight('risky', 300, 15, 10, 1), 100, false), change(flight('longer', 310, 15, 12, 1), 180, false), change(flight('through', 400, 16, 10, 1), 60, true)];
    expect(picks(risky!, longer!, through!).map(([name]) => name)).toEqual(['longer', 'through']);
    expect(picks(risky!).map(([name]) => name)).toEqual(['risky']);
  });

  it('puts the best flight overall first when there is room for it', () => {
    expect(picks(flight('balanced', 500, 15, 11, 1), flight('fast', 900, 15, 10, 1), flight('cheap', 300, 18, 30, 2)))
      .toEqual([['balanced', 'fewest-stops'], ['fast', 'fastest', 'fewest-stops'], ['cheap', 'cheapest']]);
    expect(picks(flight('balanced', 500, 15, 11, 1), flight('fast', 900, 15, 10, 0), flight('cheap', 300, 18, 30, 2))[0]).toEqual(['balanced', 'good-balance']);
  });

  it("includes a flight that the airline's own site can open", () => {
    const on = (offer: Offer, ...numbers: string[]) => ({ ...offer, flights: offer.flights!.map((leg, i) => ({ ...leg, airline: numbers[i]!.slice(0, 2), number: numbers[i]! })) });
    expect(picks(
      on(flight('mixed', 500, 15, 9, 1), 'QR 1', '6E 2'), on(flight('mixed-cheap', 300, 18, 30, 1), 'QR 3', '6E 4'),
      on(flight('cathay', 550, 16, 11, 1), 'CX 1', 'CX 2'), on(flight('qatar', 600, 17, 12, 1), 'QR 5', 'QR 6'),
    )).toEqual([['mixed', 'fastest'], ['mixed-cheap', 'cheapest'], ['qatar', 'one-airline']]);
  });

  it('leaves out other days and the same flight sold by a partner', () => {
    const partner = { ...flight('partner', 510, 18, 7, 0), flights: flight('x', 0, 18, 7, 0).flights };
    expect(picks(flight('a', 500, 18, 7, 0), partner, flight('tomorrow', 100, 42, 7, 0))).toHaveLength(1);
    expect(picks()).toEqual([]);
  });

  it('never calls an estimate the cheapest when a live price is there', () => {
    expect(picks(flight('guess', 200, 18, 7, 0, 'estimate'), flight('live', 400, 15, 12, 1)))
      .toEqual([['guess', 'fastest', 'fewest-stops'], ['live', 'cheapest']]);
  });
});

/** New York to London with flights from different airports. */
function planner() {
  const providers = createProviders({});
  const jfk = flight('direct', 700, 23, 7, 0);
  const newark = airportPlace(airportByCode('EWR')!);
  const cheap = { ...flight('cheap', 600, 20, 14, 1), from: newark };
  const offers = [jfk, cheap, flight('later', 720, 26, 7.5, 0)];
  providers.flight.search = async ({ pairs }) => offers.filter((o) => pairs.some((p) => p.from.code === o.from.code && p.to.code === o.to.code));
  return { plan: (r = trip('newYork', 'london')) => makePlanner(providers).plan(r), offers };
}
const flightOf = (i: Itinerary, j = 0) => i.journeys[j]!.segments.find((s) => s.mode === 'flight')!;
const optionFor = (i: Itinerary, key: string) => i.journeys[0]!.flightOptions!.find((o) => o.segments.some((s) => s.serviceKey === key))!;

describe('changing flight', () => {
  it('rebuilds the connections, times and total around the new flight', async () => {
    const plan = await planner().plan();
    expect(plan.journeys[0]!.flightOptions).toHaveLength(3);
    expect(flightOf(plan).serviceKey).toBe('direct');
    const changed = chooseFlight(plan, optionFor(plan, 'cheap').id)!;
    const [toAirport, flown, toDoor] = changed.journeys[0]!.segments;
    expect(flown).toMatchObject({ serviceKey: 'cheap', id: flightOf(plan).id });
    expect(toAirport!.to.code).toBe('EWR');
    expect(at(flown!.departAt) - at(toAirport!.arriveAt)).toBeGreaterThanOrEqual(150 * 60_000);
    expect(at(toDoor!.departAt)).toBeGreaterThanOrEqual(at(flown!.arriveAt) + 60 * 60_000);
    const total = changed.journeys[0]!.segments.reduce((sum, s) => sum + s.fareInDisplayCurrency.amountMinor, 0);
    expect(changed.totalFare.amountMinor).toBe(total);
    expect(changed.journeys[0]!.arriveAt).toBe(toDoor!.arriveAt);
    expect(chooseFlight(changed, plan.journeys[0]!.flightOptionId!)).toEqual(plan);
    expect(chooseFlight(plan, 'unknown')).toBeUndefined();
  });

  it('keeps a chosen cab, and keeps the flight when the trip is planned again', async () => {
    const { plan, offers } = planner();
    const first = await plan();
    const withCab = switchSegment(first, first.journeys[0]!.segments.at(-1)!.id)!;
    expect(withCab.journeys[0]!.flightOptions).toHaveLength(3);
    const changed = chooseFlight(withCab, optionFor(withCab, 'cheap').id)!;
    expect(changed.journeys[0]!.segments.at(-1)!.mode).toBe('cab');
    expect(flightOf(repeatFlights(changed, await plan())).serviceKey).toBe('cheap');
    offers.splice(1, 1, { ...offers[1]!, offerId: 'next', serviceKey: 'next' });
    expect(flightOf(repeatFlights(changed, await plan())).serviceKey).toBe('next');
  });

  it('never offers an outbound flight that lands after the return leaves', async () => {
    for (const returnDate of [inDays(41), inDays(42), inDays(60)]) {
      const plan = await planTrip(trip('newYork', 'sydney', { tripType: 'round-trip', returnDate })).catch(() => undefined);
      if (!plan) continue;
      const [out, back] = plan.journeys;
      const starts = [back!, ...(back!.flightOptions ?? [])].map((o) => at(o.segments[0]!.departAt));
      for (const o of out!.flightOptions ?? []) expect(at(o.segments.at(-1)!.arriveAt)).toBeLessThan(Math.min(...starts));
    }
  });
});
