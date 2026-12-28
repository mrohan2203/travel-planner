/** The travel card, the window seat, places in reach, races, landings and jet lag. */
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { AirportSpots, FlownLeg } from '../../shared/flightPath.ts';
import { jetLag } from '../../shared/jetLag.ts';
import { landing } from '../../shared/landing.ts';
import { LANGUAGES, languageAt, wordRows } from '../../shared/phrases.ts';
import { racer, racerAt, timeSpent } from '../../shared/race.ts';
import { seatSide } from '../../shared/seatSide.ts';
import { besideLine, HOUR, nextSun, offsetMinutes, sunAt } from '../../shared/sky.ts';
import { cardSteps, staffLanguages } from '../../shared/travelCard.ts';
import type { FlightLeg, Itinerary, Journey, Reach, Rival, Segment } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { Store } from '../src/booking/store.ts';
import { airportByCode, airportPlace } from '../src/data/world.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { createProviders } from '../src/providers/registry.ts';
import { inDays, makePlanner, PLACES, planTrip, trip } from './helpers.ts';

const place = (code: string) => airportPlace(airportByCode(code)!);
const airports: AirportSpots = Object.fromEntries(['FRA', 'LHR', 'JFK', 'DOH', 'ORD', 'DEL', 'CDG'].map((code) => [code, place(code)]));
const at = (iso: string) => Date.parse(iso);
const flown = (from: string, to: string, departs: string, arrives: string): FlownLeg =>
  ({ leg: { from: { code: from, name: from }, to: { code: to, name: to } } as FlightLeg, departs: at(departs), arrives: at(arrives), from: place(from), to: place(to) });

/** A journey of one flight, with a change at each middle airport. `times` are the instants of each leg. */
function flight(codes: string[], times: [string, string][], extra: Partial<Segment> = {}): Journey {
  const flights = times.map(([departs, arrives], i): FlightLeg => ({
    airline: 'Test Air', number: `TA ${i + 1}`, from: { code: codes[i]!, name: codes[i]! }, to: { code: codes[i + 1]!, name: codes[i + 1]! }, departLocal: '', arriveLocal: '',
    durationMin: (at(arrives) - at(departs)) / 60_000, ...(times[i + 1] ? { layoverMin: (at(times[i + 1]![0]) - at(arrives)) / 60_000 } : {}),
  }));
  const [from, to] = [place(codes[0]!), place(codes.at(-1)!)];
  const [departAt, arriveAt] = [times[0]![0], times.at(-1)![1]];
  return { direction: 'outbound', from, to, departAt, arriveAt, segments: [{ id: 'f', mode: 'flight', serviceName: 'TA 1', from, to, departAt, arriveAt, flights, ...extra } as Segment] } as Journey;
}
const clock = (ms: number, zone: string) => new Date(ms + offsetMinutes(ms, zone) * 60_000).toISOString().slice(11, 16);

describe('the sun and the globe', () => {
  it('puts the sun where almanacs do', () => {
    // Overhead at noon near the equator on the equinox, and 23.4 degrees south of it at the December solstice.
    expect(sunAt(at('2027-03-20T12:07:00Z'), { lat: 0, lon: 0 }).altitude).toBeGreaterThan(89);
    expect(sunAt(at('2027-12-22T11:58:00Z'), { lat: 51.5, lon: 0 }).altitude).toBeCloseTo(90 - 51.5 - 23.44, 0);
    expect(sunAt(at('2027-12-22T11:58:00Z'), { lat: 51.5, lon: 0 }).azimuth).toBeCloseTo(180, -1);
    // London, midsummer: up at 04:43 and down at 21:21, British Summer Time.
    const { rises, sets } = nextSun(at('2027-06-21T00:00:00Z'), { lat: 51.507, lon: -0.128 });
    expect(Math.abs(rises! - at('2027-06-21T03:43:00Z'))).toBeLessThan(4 * 60_000);
    expect(Math.abs(sets! - at('2027-06-21T20:21:00Z'))).toBeLessThan(4 * 60_000);
    // No sunrise in the far north in December.
    expect(nextSun(at('2027-12-22T00:00:00Z'), { lat: 78, lon: 16 })).toEqual({});
  });

  it('tells left from right', () => {
    const [equator, east] = [{ lat: 0, lon: 0 }, { lat: 0, lon: 20 }];
    expect(besideLine(equator, east, { lat: 1, lon: 10 })).toMatchObject({ side: 'left' });
    expect(besideLine(equator, east, { lat: 1, lon: 10 }).km).toBeCloseTo(111, 0);
    expect(besideLine(equator, east, { lat: 1, lon: 10 }).share).toBeCloseTo(0.5, 2);
    expect(besideLine(equator, east, { lat: -1, lon: -5 })).toMatchObject({ side: 'right' });
    expect(besideLine(equator, east, { lat: -1, lon: -5 }).share).toBeLessThan(0);
  });

  it('knows the clocks, with summer time', () => {
    expect(offsetMinutes(at('2027-01-10T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
    expect(offsetMinutes(at('2027-07-10T12:00:00Z'), 'America/Chicago')).toBe(-300);
    expect(offsetMinutes(at('2027-01-10T12:00:30Z'), 'America/Chicago')).toBe(-360);
  });
});

describe('which side to sit on', () => {
  it('finds the sunset on the right of a flight south, and the sunrise on the left', () => {
    const evening = seatSide(flown('LHR', 'JNB', '2027-03-21T15:00:00Z', '2027-03-22T02:00:00Z'))!;
    // West is on the right when facing south.
    expect(evening.sights).toContainEqual(expect.objectContaining({ kind: 'sunset', side: 'right' }));
    const morning = seatSide(flown('LHR', 'JNB', '2027-03-20T22:00:00Z', '2027-03-21T09:00:00Z'))!;
    expect(morning.sights).toContainEqual(expect.objectContaining({ kind: 'sunrise', side: 'left' }));
    expect(morning.sunMin.left).toBeGreaterThan(morning.sunMin.right);
    expect(morning.shade).toBe('right');
  });

  it('finds the Alps by day only', () => {
    const names = (departs: string, arrives: string) => seatSide(flown('CDG', 'FCO', departs, arrives))!.sights.filter((s) => s.kind === 'landmark').map((s) => `${s.name}, ${s.side}`);
    expect(names('2027-06-10T10:00:00Z', '2027-06-10T12:05:00Z')).toContainEqual(expect.stringMatching(/Alps|Matterhorn/));
    expect(names('2027-01-10T20:00:00Z', '2027-01-10T22:05:00Z').join()).not.toMatch(/Alps|Matterhorn/);
  });

  it('says nothing for a hop, or before the stops are known', () => {
    expect(seatSide(flown('DFW', 'AUS', '2027-06-10T10:00:00Z', '2027-06-10T10:55:00Z'))).toBeUndefined();
    expect(seatSide({ ...flown('LHR', 'JNB', '2027-03-21T15:00:00Z', '2027-03-22T02:00:00Z'), from: undefined })).toBeUndefined();
  });
});

describe('the landing', () => {
  it('knows the light, the body clock and whether transit runs', () => {
    // 01:30 in Chennai on 11 January is 14:00 in Dallas the day before.
    const night = landing(flight(['DFW', 'FRA', 'MAA'], [['2027-01-09T21:00:00Z', '2027-01-10T07:00:00Z'], ['2027-01-10T10:00:00Z', '2027-01-10T20:00:00Z']], { transitHours: { first: '05:00', last: '23:00', assumed: false } }))!;
    expect(night).toMatchObject({ light: 'night', outLight: 'night', bodyMinutes: 14 * 60, body: 'awake', aheadMin: 690 });
    // Out at 02:30, so two and a half hours before the first train.
    expect(night.transit).toMatchObject({ running: false, minutes: 150 });
    expect(clock(night.sun.rises!, 'Asia/Kolkata')).toMatch(/^06:3/);
    const day = landing(flight(['JFK', 'LHR'], [['2027-06-10T00:00:00Z', '2027-06-10T07:00:00Z']], { transitHours: { first: '05:00', last: '23:45', assumed: true } }))!;
    expect(day).toMatchObject({ light: 'day', body: 'asleep', transit: { running: true, assumed: true, minutes: 23 * 60 + 45 - 9 * 60 } });
  });

  it('is on every planned flight, and on nothing else', async () => {
    const { journeys: [far] } = await planTrip(trip('newYork', 'london'));
    const found = landing(far!)!;
    expect(found.transit).toBeDefined();
    expect(found.next!.mode).not.toBe('flight');
    expect(found.out).toBe(Date.parse(found.next!.departAt));
    const { journeys: [near] } = await planTrip(trip('newYork', 'brooklyn'));
    expect(landing(near!)).toBeUndefined();
  });
});

describe('jet lag', () => {
  const zone = 'Europe/Paris';
  it('moves the clock earlier for a flight east', () => {
    const plan = jetLag(flight(['JFK', 'CDG'], [['2027-01-10T23:00:00Z', '2027-01-11T06:30:00Z']]))!;
    // Six hours, two of them done at home by going to bed earlier.
    expect(plan).toMatchObject({ kind: 'adjust', aheadHours: 6, direction: 'earlier', days: 4 });
    expect(plan.before.map((n) => clock(n.from, 'America/New_York'))).toEqual(['22:00', '21:00']);
    expect(new Date(plan.before[1]!.from).toISOString().slice(0, 10)).toBe('2027-01-10');
    // The low point is at 08:00 on the first day: shade before it and light after it.
    expect(clock(plan.after[0]!.daylight!.from, zone)).toBe('08:30');
    // By the second day it is at 07:00, so the hours to avoid are slept through.
    expect(clock(plan.after[1]!.daylight!.from, zone)).toBe('07:00');
    expect(plan.after[1]!.shade).toBeUndefined();
    expect(clock(plan.after[1]!.coffeeUntil!, zone)).toBe('17:00');
    // 23:00 in Paris is an hour before take-off, so it is night there for the whole flight.
    expect(plan.flights[0]!.sleep).toEqual({ afterMin: 45, minutes: 360 });
  });

  it('moves it later for a flight west, and the longer way round for the far side of the world', () => {
    const west = jetLag(flight(['CDG', 'JFK'], [['2027-01-10T12:00:00Z', '2027-01-10T20:00:00Z']]))!;
    expect(west).toMatchObject({ aheadHours: -6, direction: 'later', days: 3 });
    expect(west.flights[0]!.sleep).toBeUndefined();
    // The low point is at 00:00 on arrival, so the light before it is the evening's.
    expect(clock(west.after[0]!.daylight!.from, 'America/New_York')).toBe('21:00');
    const far = jetLag(flight(['DFW', 'FRA', 'MAA'], [['2027-01-09T21:00:00Z', '2027-01-10T07:00:00Z'], ['2027-01-10T10:00:00Z', '2027-01-10T20:00:00Z']]), { airports })!;
    // 11.5 hours earlier takes 11.5 days. 12.5 hours later takes 8 and a bit.
    expect(far).toMatchObject({ aheadHours: 11.5, direction: 'later', days: 7 });
    expect(far.flights.map((f) => f.to)).toEqual(['FRA', 'MAA']);
    expect(far.flights[0]!.layover).toMatchObject({ code: 'FRA', minutes: 180, rest: false });
    // Landing at 01:30 leaves some of the night.
    expect(clock(far.after[0]!.restUntil!, 'Asia/Kolkata')).toBe('07:00');
    expect(west.after[0]!.restUntil).toBeUndefined();
    for (const { daylight, shade } of far.after) if (daylight && shade) expect(daylight.to <= shade.from || shade.to <= daylight.from).toBe(true);
  });

  it('leaves small changes and short stays alone', () => {
    const out = flight(['JFK', 'ORD'], [['2027-01-10T15:00:00Z', '2027-01-10T17:30:00Z']]);
    expect(jetLag(out)).toMatchObject({ kind: 'none', after: [] });
    const paris = flight(['JFK', 'CDG'], [['2027-01-10T23:00:00Z', '2027-01-11T06:30:00Z']]);
    const short = jetLag(paris, { comesBack: '2027-01-12T18:00:00Z' })!;
    expect(short.kind).toBe('stay-home');
    expect(clock(short.homeNight!.from, zone)).toBe('05:00');
    const back = { ...flight(['CDG', 'JFK'], [['2027-01-12T20:00:00Z', '2027-01-13T04:00:00Z']]), direction: 'return' as const };
    expect(jetLag(back, { outbound: paris })).toMatchObject({ kind: 'none', aheadHours: 0 });
    const late = { ...flight(['CDG', 'JFK'], [['2027-01-25T12:00:00Z', '2027-01-25T20:00:00Z']]), direction: 'return' as const };
    expect(jetLag(late, { outbound: paris })).toMatchObject({ aheadHours: -6, before: [] });
  });

  it('follows the traveller’s own hours', () => {
    const plan = jetLag(flight(['JFK', 'CDG'], [['2027-01-10T23:00:00Z', '2027-01-11T06:30:00Z']]), { habit: { bed: '01:00', wake: '09:00' } })!;
    expect(clock(plan.after[1]!.sleep.from, zone)).toBe('01:00');
    expect(plan.after.every((d) => d.sleep.to - d.sleep.from === 8 * HOUR)).toBe(true);
  });
});

describe('the travel card', () => {
  const ride = (from: string, to: string, departAt: string, arriveAt: string) => ({ id: from, mode: 'cab', serviceName: 'Taxi', from: place(from), to: { ...place(to), kind: 'address', label: '12 Beach Road', code: undefined }, departAt, arriveAt }) as unknown as Segment;

  it('has every word in every language', () => {
    for (const row of wordRows()) {
      expect(row).toHaveLength(Object.keys(LANGUAGES).length);
      expect(new Set(row).size, row[0]).toBe(row.length);
      expect(row.every((text) => text.trim().length > 0)).toBe(true);
    }
  });

  it('breaks the trip into steps in order', () => {
    const journey = flight(['DFW', 'FRA', 'MAA'], [['2027-01-09T21:00:00Z', '2027-01-10T07:00:00Z'], ['2027-01-10T10:00:00Z', '2027-01-10T20:00:00Z']]);
    journey.segments.push(ride('MAA', 'MAA', '2027-01-10T21:00:00Z', '2027-01-10T21:40:00Z'));
    const steps = cardSteps(journey, { f: 'ABC123' }, airports);
    expect(steps.map((s) => s.words)).toEqual(['counter', 'security', 'board', 'change', 'board', 'passport', 'cab', 'arrived']);
    expect(steps[0]!.reference).toBe('ABC123');
    expect(steps[2]).toMatchObject({ what: 'TA 1', at: { timeZone: 'America/Chicago' }, lands: { timeZone: 'Europe/Berlin' } });
    expect(steps[3]!.service).toBe('TA 2');
    expect(steps[6]!.what).toBe('12 Beach Road');
    // A time without its clock would be wrong, so it is left out until the airport is known.
    expect(cardSteps(journey)[4]!.at).toBeUndefined();
  });

  it('knows where bags and passports are dealt with', () => {
    const times: [string, string][] = [['2027-01-09T21:00:00Z', '2027-01-10T07:00:00Z'], ['2027-01-10T10:00:00Z', '2027-01-10T13:00:00Z']];
    const words = (codes: string[]) => cardSteps(flight(codes, times), {}, airports).map((s) => s.words);
    // Everyone collects bags at the first airport in the US, and control is there too.
    expect(words(['LHR', 'JFK', 'DFW'])).toEqual(['counter', 'security', 'board', 'changeBags', 'board', 'bags', 'arrived']);
    // Dublin has US control before the flight.
    expect(words(['DUB', 'ORD', 'DFW'])[3]).toBe('change');
    expect(words(['LHR', 'DEL', 'MAA'])).toContain('changeBags');
    expect(words(['JFK', 'FRA', 'FCO']).slice(3)).toEqual(['change', 'board', 'bags', 'arrived']);
    expect(cardSteps(flight(['DFW', 'JFK'], times.slice(0, 1)))[0]!.words).toBe('counterHome');
  });

  it('picks the languages that people on the way read', () => {
    expect(languageAt(place('MAA'))).toBe('ta');
    expect(languageAt(place('DEL'))).toBe('hi');
    expect(languageAt(place('NRT'))).toBe('en');
    const { segments } = flight(['DFW', 'FRA', 'MAA'], [['2027-01-09T21:00:00Z', '2027-01-10T07:00:00Z'], ['2027-01-10T10:00:00Z', '2027-01-10T20:00:00Z']]);
    expect(staffLanguages(segments, 'en', airports)).toEqual(['ta', 'de']);
    expect(staffLanguages(segments, 'ta', airports)).toEqual(['de']);
  });
});

describe('a race', () => {
  it('sets both off at the same moment and adds up the time', async () => {
    const itinerary = await makePlanner().plan(trip('newYork', 'london'));
    const journey = itinerary.journeys[0]!;
    const r = racer('Plan', journey.segments, airports);
    expect(r.minutes).toBe(journey.durationMin);
    expect(r.stages[0]!.from).toBe(0);
    r.stages.slice(1).forEach((s, i) => expect(s.from).toBe(r.stages[i]!.to));
    const spent = timeSpent(r);
    expect(spent.flying + spent.moving + spent.waiting).toBe(r.minutes);
    expect(racerAt(r, 0).at.lat).toBeCloseTo(PLACES.newYork.lat, 3);
    expect(racerAt(r, r.minutes + 5)).toEqual({ at: r.stages.at(-1)!.end });
  });

  it('finds the train for a plan that flies, and the plane for one that does not', async () => {
    const planner = makePlanner();
    const city = (key: 'london' | 'paris') => ({ ...PLACES[key], label: key, city: true });
    const flies = await planner.plan({ ...trip('london', 'paris'), origin: city('london'), destination: city('paris') });
    expect(flies.journeys[0]!.segments.some((s) => s.mode === 'flight')).toBe(true);
    const [train] = await planner.rivals(flies);
    expect(train).toMatchObject({ name: 'By train' });
    expect(train!.segments.some((s) => s.mode === 'flight')).toBe(false);
    const rides = await planner.plan(trip('london', 'paris'));
    expect(rides.journeys[0]!.segments.some((s) => s.mode === 'train')).toBe(true);
    expect((await planner.rivals(rides))[0]).toMatchObject({ name: 'By plane' });
    expect(await planner.rivals(await planner.plan(trip('newYork', 'london')))).toEqual([]);
  });
});

describe('how far can I get', () => {
  const ask = (extra: Partial<Parameters<ReturnType<typeof makePlanner>['reach']>[1]> = {}) =>
    makePlanner().reach(PLACES.london, { departDate: inDays(3), departTime: '09:00', arriveDate: inDays(4), arriveTime: '19:00', budget: { amountMinor: 200_00, currency: 'USD' }, ...extra });

  it('keeps to the budget and the clock at each place', async () => {
    const { places, hubs } = await ask();
    expect(places.length).toBeGreaterThan(40);
    expect(hubs).toContain('LHR');
    for (const p of places) {
      expect(p.cost.currency).toBe('USD');
      expect(p.cost.amountMinor).toBeLessThanOrEqual(200_00);
      expect(new Date(Date.parse(p.arriveAt) + offsetMinutes(Date.parse(p.arriveAt), p.timeZone) * 60_000).toISOString().slice(0, 16) <= `${inDays(4)}T19:00`).toBe(true);
      expect(p.minutes).toBeGreaterThan(0);
    }
    expect(new Set(places.map((p) => `${p.city},${p.hub.countryCode}`)).size).toBe(places.length);
    expect(places.some((p) => p.mode === 'train' && p.city === 'Paris') || places.some((p) => p.city === 'Paris')).toBe(true);
  });

  it('reaches further with more money, and nowhere with almost none', async () => {
    const [little, plenty] = await Promise.all([ask(), ask({ budget: { amountMinor: 900_00, currency: 'USD' } })]);
    expect(plenty.places.length).toBeGreaterThan(little.places.length);
    expect(plenty.places.some((p) => p.via)).toBe(true);
    expect((await ask({ budget: { amountMinor: 5_00, currency: 'USD' } })).places).toEqual([]);
  });
});

describe('over the web', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());
  const serve = async () => {
    const providers = createProviders({});
    const server = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'links' }).listen(0);
    await new Promise((ready) => server.once('listening', ready));
    close = () => server.close();
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    return async (path: string, body?: unknown) => {
      const response = await fetch(url + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() as { error?: { message: string } } };
    };
  };

  it('answers for reach, rivals and airports', async () => {
    const ask = await serve();
    const body = { origin: PLACES.london, budget: 150, currency: 'GBP', departDate: inDays(3), departTime: '09:00', arriveDate: inDays(4), arriveTime: '19:00' };
    const reach = await ask('/reach', body);
    expect(reach.status).toBe(200);
    expect((reach.data as unknown as Reach).places[0]!.cost.currency).toBe('GBP');
    expect((await ask('/reach', { ...body, budget: 0 })).data.error!.message).toBe('Enter a budget above zero.');
    expect((await ask('/reach', { ...body, departDate: '2027-02-31' })).status).toBe(400);
    expect((await ask('/reach', { ...body, departDate: inDays(400), arriveDate: inDays(401) })).status).toBe(422);
    const { data: planned } = await ask('/itineraries', trip('london', 'paris'));
    const { status, data } = await ask(`/itineraries/${(planned as unknown as Itinerary).id}/rivals`, {});
    expect([status, (data as unknown as { rivals: Rival[] }).rivals[0]!.name]).toEqual([200, 'By plane']);
    expect((await ask('/itineraries/none/rivals', {})).status).toBe(410);
    expect((await ask('/airports?codes=FRA')).data).toMatchObject({ FRA: { timeZone: 'Europe/Berlin', countryCode: 'DE' } });
  });
});
