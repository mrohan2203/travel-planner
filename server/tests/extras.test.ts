import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { costOf, wholeTrip } from '../../shared/cost.ts';
import { delayKey, followJourney } from '../../shared/tripDay.ts';
import type { FlightLeg, Itinerary, Offer, RunningStatus, Segment } from '../../shared/types.ts';
import { pickUpMessage, toCalendar } from '../../shared/share.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { openChecklist, reportSegment } from '../src/booking/checklist.ts';
import { setCardFee, setEnteredFee } from '../src/booking/fees.ts';
import { enterDelay, StatusChecker } from '../src/booking/running.ts';
import { setAirlinePrice } from '../src/booking/sellers.ts';
import { Store } from '../src/booking/store.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { stopChecks } from '../src/planner/stopChecks.ts';
import { AeroDataBoxStatus } from '../src/providers/live/flightStatus.ts';
import { createProviders } from '../src/providers/registry.ts';
import { makePlanner, planTrip, trip } from './helpers.ts';

const at = (iso: string) => Date.parse(iso);
const flightOf = (i: Itinerary) => i.journeys[0]!.segments.find((s) => s.mode === 'flight')!;
afterEach(() => vi.unstubAllGlobals());

describe('true total cost', () => {
  it('adds the card fee only to fares in another currency, and entered fees to the flight', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const flight = flightOf(plan);
    const abroad = plan.journeys[0]!.segments.filter((s) => s.fare.currency !== 'USD');
    expect(abroad.length).toBeGreaterThan(0);
    const changed = setEnteredFee(setCardFee(plan, 3), flight.offerId, 45);
    const card = abroad.reduce((n, s) => n + Math.round(s.fareInDisplayCurrency.amountMinor * 0.03), 0);
    expect(changed.totalFare.amountMinor).toBe(plan.totalFare.amountMinor + card + 4500);
    expect(costOf(flightOf(changed)).amountMinor).toBe(flight.fareInDisplayCurrency.amountMinor + 4500);
    expect(setEnteredFee(setCardFee(changed, 0), flight.offerId, null).totalFare).toEqual(plan.totalFare);
    // Every flight on offer carries the card fee, so the comparison is fair.
    for (const o of changed.journeys[0]!.flightOptions!) for (const s of o.segments) expect(s.fees?.some((f) => f.kind === 'card') ?? false).toBe(s.fare.currency !== 'USD');
  });

  it('keeps fees when the price changes, and works out the card fee on the new one', async () => {
    const plan = setEnteredFee(setCardFee(await planTrip(trip('newYork', 'london')), 2), flightOf(await planTrip(trip('newYork', 'london'))).offerId, 30);
    const { offerId } = flightOf(plan);
    const next = flightOf(setAirlinePrice(plan, offerId, { site: flightOf(plan).provider, fare: { amountMinor: 50_000, currency: 'GBP' }, quote: { kind: 'entered', note: '' } }));
    expect(next.fees!.find((f) => f.kind === 'entered')!.amount.amountMinor).toBe(3000);
  });

  it('counts fees in what is booked so far', async () => {
    const booking = openChecklist(setCardFee(await planTrip(trip('newYork', 'london')), 3));
    for (const { segmentId } of [...booking.segments]) reportSegment(booking, segmentId, { outcome: 'booked' });
    expect(booking.totalFare).toEqual(booking.itinerary.totalFare);
  });

  it('says when a fare leaves the bags out', async () => {
    const bags = { cabin: 1, checked: 1 };
    const providers = createProviders({});
    const search = providers.flight.search.bind(providers.flight);
    let asked: unknown;
    providers.flight.search = async (q) => { asked = q.bags; return (await search(q)).map((o, i) => (i % 2 ? { ...o, bags } : o)); };
    const plan = await makePlanner(providers).plan(trip('newYork', 'london', { bags }));
    expect(asked).toEqual(bags);
    for (const o of plan.journeys[0]!.flightOptions!) {
      const f = o.segments.find((s) => s.mode === 'flight')!;
      expect(f.bagsMissing ?? false).toBe(!f.bags);
    }
    expect(flightOf(await planTrip(trip('newYork', 'london'))).bagsMissing).toBeUndefined();
  });
});

const place = (code: string) => airportPlace(airportByCode(code)!);
const leg = (airline: string, from: string, to: string, arriveLocal: string, layoverMin?: number): FlightLeg => ({
  airline, from: { code: from, name: from }, to: { code: to, name: to }, departLocal: '2027-02-10T10:00', arriveLocal, durationMin: 300, ...(layoverMin ? { layoverMin } : {}),
});
const offer = (from: string, to: string, flights: FlightLeg[]) => ({ from: place(from), to: place(to), flights }) as Offer;

describe('layover and visa check', () => {
  it('points to the rules only where the trip crosses another country', () => {
    const [ny, mumbai] = stopChecks(offer('DFW', 'MAA', [
      leg('Frontier Airlines', 'DFW', 'JFK', '2027-02-10T20:00', 840), leg('Air India', 'JFK', 'BOM', '2027-02-12T11:00', 120), leg('Air India', 'BOM', 'MAA', ''),
    ]));
    expect(ny).toMatchObject({ overnight: true, separateTickets: true, country: 'United States' });
    expect(ny!.border).toBeUndefined();
    expect(mumbai).toMatchObject({ overnight: false, separateTickets: false });
    expect(mumbai!.border).toBeUndefined();
  });

  it.each([
    ['LHR', 'gov.uk'], ['YYZ', 'canada.ca'], ['FRA', 'ec.europa.eu'], ['DOH', 'iata.org'],
  ])('links to an official page for %s', (code, site) => {
    const [stop] = stopChecks(offer('DFW', 'MAA', [leg('A', 'DFW', code, '2027-02-10T12:00', 120), leg('A', code, 'MAA', '')]));
    expect(new URL(stop!.border!.link.url).hostname).toContain(site);
  });

  it('says passport control is passed when a second flight is inside Schengen, and for any change in the US', () => {
    const text = (from: string, to: string, ...flights: FlightLeg[]) => stopChecks(offer(from, to, flights))[0]!.border!.text;
    expect(text('JFK', 'IST', leg('A', 'JFK', 'FRA', '2027-02-10T12:00', 120), leg('A', 'FRA', 'ATH', '2027-02-10T16:00', 90), leg('A', 'ATH', 'IST', ''))).toContain('go through passport control');
    expect(text('LHR', 'GRU', leg('A', 'LHR', 'JFK', '2027-02-10T12:00', 120), leg('A', 'JFK', 'GRU', ''))).toContain('US passport control');
  });

  it('adds entry rules to international flights only', async () => {
    expect(flightOf(await planTrip(trip('newYork', 'london'))).entry!.link.url).toContain('gov.uk');
    expect(flightOf(await planTrip(trip('honolulu', 'maui'))).entry).toBeUndefined();
  });
});

const status = (departLate: number, arriveLate = departLate, extra: Partial<RunningStatus> = {}): RunningStatus => ({ departLate, arriveLate, source: 'entered', checkedAt: '', ...extra });

describe('trip day', () => {
  it('moves the ride after a late flight, and lets the ride before it wait', async () => {
    const journey = (await planTrip(trip('newYork', 'london', { arriveBy: '10:00' }))).journeys[0]!;
    const [ride, flight, last] = journey.segments as [Segment, Segment, Segment];
    const before = at(ride.departAt) - 3_600_000;
    const onTime = followJourney(journey, {}, before);
    expect(onTime.broken).toBeUndefined();
    expect(onTime.checks.map((c) => c.spareMin)).toEqual(journey.lateChecks!.map((c) => c.spareMin));
    expect(onTime.segments.map((s) => s.state)).toEqual(['next', 'later', 'later']);
    const lastLeg = flight.flights!.length - 1;
    const late = followJourney(journey, { [delayKey(flight.id, 0)]: status(60), [delayKey(flight.id, lastLeg)]: status(60) }, before);
    expect(late.segments[0]).toMatchObject({ couldWaitMin: 60, expectedDeparts: at(ride.departAt) });
    expect(late.segments[2]!.expectedArrives).toBe(at(last.arriveAt) + 3_600_000);
    expect(late.checks.at(-1)!.spareMin).toBe(journey.lateChecks!.at(-1)!.spareMin - 60);
    const veryLate = followJourney(journey, { [delayKey(flight.id, lastLeg)]: status(600) }, before);
    expect(veryLate.broken?.kind).toBe('deadline');
    expect(followJourney(journey, { [delayKey(flight.id, 0)]: status(0, 0, { cancelled: true }) }, before).broken?.kind).toBe('cancelled');
    expect(followJourney(journey, {}, at(journey.arriveAt) + 1).segments.every((s) => s.state === 'done')).toBe(true);
    expect(followJourney(journey, {}, at(flight.departAt) + 60_000).segments[1]!.state).toBe('now');
  });

  it('warns when a late first flight eats the change, unless the second is late too', async () => {
    const journey = (await planTrip(trip('newYork', 'sydney'))).journeys[0]!;
    const flight = journey.segments.find((s) => (s.flights?.length ?? 0) > 1)!;
    const late = flight.flights![0]!.layoverMin!;
    const running = { [delayKey(flight.id, 0)]: status(late) };
    expect(followJourney(journey, running, 0).broken).toMatchObject({ kind: 'change' });
    expect(followJourney(journey, { ...running, [delayKey(flight.id, 1)]: status(late) }, 0).broken).toBeUndefined();
  });

  it('records a delay on flights and trains only, and takes it back', async () => {
    const booking = openChecklist(await planTrip(trip('newYork', 'london')));
    const flight = flightOf(booking.itinerary);
    expect(enterDelay(booking, booking.itinerary.journeys[0]!.segments[0]!.id, 0, 30)).toBe(false);
    expect(enterDelay(booking, flight.id, 9, 30)).toBe(false);
    expect(enterDelay(booking, flight.id, 0, 30)).toBe(true);
    expect(booking.running![delayKey(flight.id)]).toMatchObject({ departLate: 30, arriveLate: 30, source: 'entered' });
    enterDelay(booking, flight.id, 0, null);
    expect(booking.running).toEqual({});
  });

  it('reads live status for the right leg, and asks only near the flight and not too often', async () => {
    const movement = (iata: string, scheduled: string, revised?: string) => ({ airport: { iata }, scheduledTime: { utc: scheduled }, ...(revised ? { revisedTime: { utc: revised } } : {}), terminal: '4' });
    const fetched = vi.fn(async () => Response.json([
      { status: 'Expected', departure: movement('BOS', '2027-02-10 10:00Z'), arrival: movement('JFK', '2027-02-10 11:00Z') },
      { status: 'GateClosed', departure: { ...movement('JFK', '2027-02-10 23:00Z', '2027-02-10 23:45Z'), gate: 'B32' }, arrival: movement('LHR', '2027-02-11 06:00Z') },
    ]));
    vi.stubGlobal('fetch', fetched);
    const source = new AeroDataBoxStatus('key');
    expect(await source.check({ ...leg('A', 'JFK', 'LHR', ''), number: 'BA 178' })).toMatchObject({ departLate: 45, arriveLate: 45, gate: 'B32', departTerminal: '4', status: 'Gate Closed', source: 'live' });
    expect((fetched.mock.calls[0] as unknown[])[0]).toBe('https://prod.api.market/api/v1/aedbx/aerodatabox/flights/number/BA178/2027-02-10');

    const booking = openChecklist(await planTrip(trip('newYork', 'london')));
    const flight = flightOf(booking.itinerary);
    flight.flights!.forEach((f) => { f.number ??= 'BA 1'; });
    const check = vi.fn(async () => status(5));
    const checker = new StatusChecker({ name: 'Test', check });
    expect(await checker.check(booking, at(flight.departAt) - 30 * 3_600_000)).toEqual({});
    const near = at(flight.departAt) - 3_600_000;
    expect(Object.keys(await checker.check(booking, near))).toHaveLength(flight.flights!.length);
    await checker.check(booking, near + 60_000);
    expect(check).toHaveBeenCalledTimes(flight.flights!.length);
  });
});

describe('save and share', () => {
  it('writes a calendar file with an event for each part, in UTC, with short lines', async () => {
    const plan = await planTrip(trip('newYork', 'london'));
    const flight = flightOf(plan);
    const file = toCalendar(plan, { [flight.id]: 'ABC,123' });
    expect(file.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const text = file.replace(/\r\n /g, '');
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(text).toContain(`DTSTART:${flight.departAt.slice(0, 19).replace(/[-:]/g, '')}Z`);
    expect(text).toContain('Reference ABC\\,123');
  });

  it('tells the person waiting when and where, without prices or references', async () => {
    const message = pickUpMessage((await planTrip(trip('newYork', 'london'))).journeys[0]!);
    expect(message).toMatch(/\((LHR|LGW|STN|LTN|LCY)\)/);
    expect(message).not.toMatch(/[$£]/);
  });
});

describe('API', () => {
  let server: Server | undefined;
  afterEach(() => void server?.close());
  it('compares days, changes costs and records delays', async () => {
    const providers = createProviders({});
    const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'links' });
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const request = trip('newYork', 'london');
    const { body: plan } = await post('/itineraries', request) as { body: Itinerary };
    const day = await post('/day-checks', request);
    expect(day.body.journeys[0]).toEqual(plan.journeys[0]!.flightOptions!.map((o) => ({ minutes: wholeTrip(o.segments).minutes, cost: wholeTrip(o.segments).money, live: false })));
    const flight = flightOf(plan);
    expect((await post(`/itineraries/${plan.id}/costs`, { offerId: flight.offerId, fee: 20 })).body.totalFare.amountMinor).toBe(plan.totalFare.amountMinor + 2000);
    expect((await post(`/itineraries/${plan.id}/costs`, { offerId: 'none', fee: 20 })).status).toBe(404);
    expect((await post(`/itineraries/${plan.id}/costs`, { cardFeePercent: 50 })).status).toBe(400);
    const { body: booking } = await post('/bookings', { itineraryId: plan.id });
    expect((await post(`/bookings/${booking.id}/delays`, { segmentId: flight.id, minutes: 40 })).body.running[delayKey(flight.id)].departLate).toBe(40);
    expect((await post(`/bookings/${booking.id}/status`, {})).status).toBe(200);
  });
});
