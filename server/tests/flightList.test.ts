import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { answersFor, answerTo, carryOver, daysLater, filterFlights, filtersOn, lowestOf, NO_FILTER, sortFlights } from '../../shared/flightFilter.ts';
import { journeyName, legsOf, tripKey } from '../../shared/trip.ts';
import type { Itinerary, Journey, ListedFlight, Offer } from '../../shared/types.ts';
import { Accounts } from '../src/account/accounts.ts';
import type { Mailer, Message } from '../src/account/mailer.ts';
import { checkDaily } from '../src/account/watches.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { Store } from '../src/booking/store.ts';
import { FileDatabase } from '../src/database/fileDatabase.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { createProviders } from '../src/providers/registry.ts';
import { localDate } from '../src/util/time.ts';
import { inDays, makePlanner, PLACES, planTrip, trip } from './helpers.ts';

const flightOf = (journey: Journey) => journey.segments.find((s) => s.mode === 'flight')!;

/** Sells the sample flights as if they were live, times `factor.now`. */
function liveProviders() {
  const providers = createProviders({});
  const factor = { now: 1 };
  const search = providers.flight.search.bind(providers.flight);
  const live = (o: Offer, more = 0): Offer => ({ ...o, bags: { cabin: 0, checked: 0 }, fare: { ...o.fare, amountMinor: Math.round(o.fare.amountMinor * factor.now) + more }, quote: { kind: 'live', note: 'Test' } });
  providers.flight.search = async (query) => (await search(query)).map((o) => live(o));
  providers.flight.priceWithBags = async (flight, bags) => ({ ...flight, bags, bagsAsked: bags, fare: { ...flight.fare, amountMinor: flight.fare.amountMinor + 3000 * bags.cabin + 5000 * bags.checked } });
  return { providers, factor };
}

/** Finds `first` flights at once, and all of them when everything is asked for. */
function inParts(first: number) {
  const { providers } = liveProviders();
  const search = providers.flight.search.bind(providers.flight);
  const queries: Parameters<typeof search>[0][] = [];
  Object.assign(providers.flight, { searchesInParts: true });
  providers.flight.search = async (query) => {
    queries.push(query);
    const all = await search(query);
    return query.effort === 'first' ? all.slice(0, first) : all;
  };
  return { providers, queries };
}

describe('the flights that come after the first ones', () => {
  const ids = (journey: Journey) => journey.flightList!.map((f) => f.offerId);

  it('make the list longer, under the same plan, and keep what was on offer', async () => {
    const { providers, queries } = inParts(2);
    const planner = makePlanner(providers);
    const plan = await planner.plan(trip('newYork', 'london'), [], { effort: 'first' });
    expect(plan.moreToCome).toBe(true);
    expect(queries).toHaveLength(1);
    providers.flight.search = async () => [];
    // Even a search that finds nothing takes nothing away.
    expect(ids((await planner.withAllFlights(plan)).journeys[0]!)).toEqual(ids(plan.journeys[0]!));
    const whole = inParts(2);
    const all = await makePlanner(whole.providers).withAllFlights(plan);
    expect(all).toMatchObject({ id: plan.id, expiresAt: plan.expiresAt });
    expect(all.moreToCome).toBeUndefined();
    expect(whole.queries.every((q) => q.background)).toBe(true);
    expect(ids(all.journeys[0]!)).toEqual(expect.arrayContaining(ids(plan.journeys[0]!)));
    expect(ids(all.journeys[0]!).length).toBeGreaterThan(ids(plan.journeys[0]!).length);
  });

  it('are not promised by a source that finds everything at once', async () => {
    expect((await makePlanner(liveProviders().providers).plan(trip('newYork', 'london'), [], { effort: 'first' })).moreToCome).toBeUndefined();
  });

  it('look up both ways of a round trip at the same time', async () => {
    const { providers } = inParts(3);
    const search = providers.flight.search.bind(providers.flight);
    let [running, most] = [0, 0];
    providers.flight.search = async (query) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running--;
      return search(query);
    };
    await makePlanner(providers).plan(trip('newYork', 'london', { tripType: 'round-trip', returnDate: inDays(50) }), [], { effort: 'first' });
    expect(most).toBe(2);
  });

  it('leave a flight that the traveller has picked alone', async () => {
    const { providers } = inParts(2);
    const store = new Store();
    const app = createApp({ planner: makePlanner(providers), agent: new BookingAgent(providers), store, geocoder: createGeocoder({}), mockProviders: true, liveFlights: 'Test', bookingMode: 'links' });
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const post = async (path: string, body: object): Promise<Itinerary> =>
      (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/itineraries${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    try {
      const plan = await post('', trip('newYork', 'london'));
      const more = post(`/${plan.id}/more`, { settled: false });
      const picked = await post(`/${plan.id}/pick`, { direction: 'outbound', offerId: ids(plan.journeys[0]!).at(-1)! });
      await more;
      const all = await post(`/${plan.id}/more`, { settled: true });
      expect(all.moreToCome).toBeUndefined();
      expect(all.journeys[0]!.segments).toEqual(picked.journeys[0]!.segments);
      expect(ids(all.journeys[0]!).length).toBeGreaterThan(ids(plan.journeys[0]!).length);
    } finally {
      server.close();
    }
  });
});

describe('picking any flight of the list', () => {
  it('lists more flights than the cards show, all on the day, without the best one twice', async () => {
    const journey = (await planTrip(trip('newYork', 'london'))).journeys[0]!;
    const list = journey.flightList!;
    expect(list.length).toBeGreaterThan(journey.flightOptions!.length);
    expect(new Set(list.map((f) => f.offerId)).size).toBe(list.length);
    expect(list.map((f) => f.offerId)).toContain(flightOf(journey).offerId);
    expect(new Set(list.map((f) => localDate(f.departAt, f.from.timeZone))).size).toBe(1);
  });

  it('builds the rides around the flight that was picked, and offers it as a card', async () => {
    const planner = makePlanner();
    const plan = await planner.plan(trip('newYork', 'london'));
    const cards = plan.journeys[0]!.flightOptions!.map((o) => o.segments.find((s) => s.mode === 'flight')!.offerId);
    const other = plan.journeys[0]!.flightList!.findLast((f) => !cards.includes(f.offerId))!;
    const picked = (await planner.pickFlight(plan, 'outbound', other.offerId))!;
    const journey = picked.journeys[0]!;
    expect(flightOf(journey).offerId).toBe(other.offerId);
    expect(journey.flightOptions!.at(-1)!.labels).toEqual(['your-pick']);
    journey.segments.slice(1).forEach((s, i) => expect(Date.parse(s.departAt)).toBeGreaterThanOrEqual(Date.parse(journey.segments[i]!.arriveAt)));
    expect(picked.totalFare.amountMinor).toBe(journey.segments.reduce((n, s) => n + s.fareInDisplayCurrency.amountMinor, 0));
  });

  it('leaves the other journey alone on a round trip, and answers nothing for a flight it does not know', async () => {
    const planner = makePlanner();
    const plan = await planner.plan(trip('newYork', 'london', { tripType: 'round-trip', returnDate: inDays(47) }));
    const wanted = plan.journeys[1]!.flightList!.at(-1)!;
    const picked = (await planner.pickFlight(plan, 'return', wanted.offerId))!;
    expect(flightOf(picked.journeys[1]!).offerId).toBe(wanted.offerId);
    expect(picked.journeys[0]).toEqual(plan.journeys[0]);
    expect(await planner.pickFlight(plan, 'return', 'nothing')).toBeUndefined();
    expect(await planner.pickFlight(plan, 'leg-3', wanted.offerId)).toBeUndefined();
  });

  it('prices a flight with more bags, and books it with them', async () => {
    const { providers } = liveProviders();
    const planner = makePlanner(providers);
    const plan = await planner.plan(trip('newYork', 'london'));
    const flight = plan.journeys[0]!.flightList![0]!;
    const details = (await planner.flightDetails(plan, 'outbound', flight.offerId))!;
    expect(details.fares.map((f) => f.price.amountMinor - flight.fareInDisplayCurrency.amountMinor)).toEqual([0, 3000, 8000]);
    expect(details.incomplete).toBeUndefined();
    const picked = (await planner.pickFlight(plan, 'outbound', flight.offerId, { cabin: 1, checked: 1 }))!;
    expect(flightOf(picked.journeys[0]!)).toMatchObject({ bags: { cabin: 1, checked: 1 }, bagsAsked: { cabin: 1, checked: 1 } });
    expect(flightOf(picked.journeys[0]!).fareInDisplayCurrency).toEqual(details.fares[2]!.price);
    providers.flight.priceWithBags = async () => { throw new Error('No answer'); };
    expect(await planner.flightDetails(plan, 'outbound', flight.offerId)).toMatchObject({ fares: [{ price: flight.fareInDisplayCurrency }], incomplete: true });
  });
});

describe('cabins and trips with several cities', () => {
  const more = [
    { origin: PLACES.london, destination: PLACES.sydney, departDate: inDays(45) },
    { origin: PLACES.sydney, destination: PLACES.newYork, departDate: inDays(55) },
  ];
  it('asks for the cabin and says so', async () => {
    const [economy, business] = await Promise.all([planTrip(trip('newYork', 'london')), planTrip(trip('newYork', 'london', { cabin: 'business' }))]);
    expect(flightOf(business.journeys[0]!).cabin).toBe('business');
    expect(lowestOf(business.journeys[0]!.flightList!)!.fareInDisplayCurrency.amountMinor).toBeGreaterThan(2 * lowestOf(economy.journeys[0]!.flightList!)!.fareInDisplayCurrency.amountMinor);
  });

  it('plans every part on its own day', async () => {
    const plan = await planTrip(trip('newYork', 'london', { tripType: 'multi-city', more }));
    expect(plan.journeys.map((j) => j.direction)).toEqual(['outbound', 'leg-2', 'leg-3']);
    expect(plan.journeys.map((j) => localDate(j.departAt, j.from.timeZone))).toEqual([inDays(40), inDays(45), inDays(55)]);
    expect(plan.journeys.map((j) => journeyName(j.direction, plan.request))).toEqual(['Trip 1', 'Trip 2', 'Trip 3']);
    expect(plan.totalFare.amountMinor).toBe(plan.journeys.reduce((n, j) => n + j.totalFare.amountMinor, 0));
    expect(legsOf(plan.request)).toHaveLength(3);
  });

  it.each([
    ['none after the first', [], 'more.0'],
    ['dates in the wrong order', [more[1]!, more[0]!], 'more.1'],
    ['a part that goes nowhere', [{ ...more[0]!, destination: PLACES.london }], 'more.0'],
  ])('refuses %s', async (_name, parts, field) => {
    await expect(planTrip(trip('newYork', 'london', { tripType: 'multi-city', more: parts }))).rejects.toMatchObject({ field });
  });

  it('keeps the key of searches saved before cabins and several cities', () => {
    const plain = trip('newYork', 'london');
    expect(tripKey({ ...plain, cabin: 'economy' })).toBe(tripKey(plain));
    expect(tripKey({ ...plain, cabin: 'first' })).not.toBe(tripKey(plain));
    expect(tripKey({ ...plain, more })).not.toBe(tripKey(plain));
  });
});

describe('filters and sorting', () => {
  const place = (code: string) => ({ label: code, code, lat: 0, lon: 0, timeZone: 'UTC', kind: 'airport' });
  /** `path` is the airports, `hours` the departure and arrival hour, on days that follow when the arrival is past 24. */
  const flight = (offerId: string, price: number, path: string[], [out, back]: [number, number], extra: object = {}, airline = 'Air One') => {
    const at = (h: number) => new Date(Date.UTC(2027, 1, 10, h)).toISOString();
    const step = (back - out) / (path.length - 1);
    return {
      offerId, from: place(path[0]!), to: place(path.at(-1)!), departAt: at(out), arriveAt: at(back), durationMin: (back - out) * 60, quote: { kind: 'live', note: '' }, fareInDisplayCurrency: { amountMinor: price, currency: 'USD' },
      flights: path.slice(1).map((to, i) => ({ airline, from: { code: path[i], name: '' }, to: { code: to, name: '' }, departLocal: at(out + i * step).slice(0, 16), arriveLocal: at(out + (i + 1) * step).slice(0, 16) })), ...extra,
    } as unknown as ListedFlight;
  };
  const list = [
    flight('direct', 900, ['AAA', 'BBB'], [9, 14], { bags: { cabin: 1, checked: 0 } }),
    flight('night', 400, ['AAA', 'HUB', 'BBB'], [20, 30], { oneTicket: false }, 'Air Two'),
    flight('one-ticket', 500, ['AAA', 'HUB', 'CCC'], [13, 21], { oneTicket: true }),
    flight('guess', 100, ['AAA', 'X', 'Y', 'BBB'], [3, 23], { quote: { kind: 'estimate', note: '' } }),
  ];
  const ids = (found: ListedFlight[]) => found.map((f) => f.offerId);

  it.each([
    [{ stops: ['0'] }, ['direct']], [{ stops: ['0', '2'] }, ['direct', 'guess']], [{ airlines: ['Air Two'] }, ['night']], [{ departs: ['early', 'evening'] }, ['night', 'guess']],
    [{ arrives: ['morning'] }, ['night']], [{ to: ['CCC'] }, ['one-ticket']], [{ via: ['HUB'] }, ['night', 'one-ticket']], [{ cabinBag: true }, ['direct']],
    [{ oneTicket: true }, ['direct', 'one-ticket']], [{ live: true, maxMin: 480 }, ['direct', 'one-ticket']], [{ stops: ['1'], to: ['BBB'], oneTicket: true }, []],
  ])('keeps what fits %j', (filter, wanted) => {
    expect(ids(filterFlights(list, { ...NO_FILTER, ...filter }))).toEqual(wanted);
  });

  it('counts what each answer would leave, next to the other filters', () => {
    const filter = { ...NO_FILTER, via: ['HUB'], stops: ['0'] };
    expect(filtersOn(filter)).toBe(2);
    expect(answersFor(list, filter, 'stops').map((a) => [a.value, a.count, a.from?.amountMinor])).toEqual([['0', 0, undefined], ['1', 2, 400], ['2', 0, undefined]]);
    expect(answerTo(list, NO_FILTER, 'oneTicket')).toMatchObject({ count: 2, from: { amountMinor: 500 } });
    expect(answerTo(list, NO_FILTER, 'checkedBag')).toBeUndefined();
  });

  it('takes the filters along to another day, without what is not there', () => {
    const filter = { ...NO_FILTER, stops: ['0', '1'], via: ['HUB'], cabinBag: true, oneTicket: true, maxMin: 500 };
    expect(carryOver(filter, list)).toEqual(filter);
    expect(carryOver(filter, [list[1]!])).toEqual({ ...NO_FILTER, stops: ['1'], via: ['HUB'] });
  });

  it('never calls an estimate the cheapest while something is on sale', () => {
    expect(lowestOf(list)!.offerId).toBe('night');
    expect(ids(sortFlights(list, 'cheapest'))).toEqual(['night', 'one-ticket', 'direct', 'guess']);
    expect(ids(sortFlights(list, 'shortest'))).toEqual(['direct', 'one-ticket', 'night', 'guess']);
    expect(ids(sortFlights(list, 'departs-first'))).toEqual(['guess', 'direct', 'one-ticket', 'night']);
    expect(ids(sortFlights(list, 'arrives-last'))).toEqual(['night', 'guess', 'one-ticket', 'direct']);
    expect(ids(sortFlights(list, 'recommended'))).toEqual(ids(list));
    expect(list.map(daysLater)).toEqual([0, 1, 0, 0]);
  });
});

describe('the pages of the API', () => {
  const servers: Server[] = [];
  afterAll(() => servers.forEach((s) => s.close()));

  async function start(cronSecret?: string) {
    const { providers, factor } = liveProviders();
    const accounts = await Accounts.open(new FileDatabase(':memory:'));
    const sent: Message[] = [];
    const mailer: Mailer = { kind: 'smtp', send: async (m) => void sent.push(m) };
    const planner = makePlanner(providers);
    const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner, agent: new BookingAgent(providers), store: new Store(), mockProviders: true, liveFlights: 'Test', bookingMode: 'links', accounts, mailer, cronSecret });
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    servers.push(server);
    let cookie = '';
    const call = async (method: string, path: string, body?: unknown, headers = {}) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: res.status, body: await res.json() };
    };
    return { call, accounts, planner, mailer, sent, factor };
  }

  it('opens a flight, picks it, and keeps it for the booking', async () => {
    const { call } = await start();
    const plan = (await call('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
    const { offerId } = plan.journeys[0]!.flightList!.at(-1)!;
    expect((await call('POST', `/itineraries/${plan.id}/flight-details`, { direction: 'outbound', offerId })).body.flight.offerId).toBe(offerId);
    expect((await call('POST', `/itineraries/${plan.id}/pick`, { direction: 'outbound', offerId: 'gone' })).status).toBe(404);
    expect((await call('POST', `/itineraries/${plan.id}/pick`, { direction: 'sideways', offerId })).status).toBe(400);
    const picked = (await call('POST', `/itineraries/${plan.id}/pick`, { direction: 'outbound', offerId })).body as Itinerary;
    expect(flightOf(picked.journeys[0]!).offerId).toBe(offerId);
    const booking = (await call('POST', '/bookings', { itineraryId: plan.id })).body;
    expect(flightOf(booking.itinerary.journeys[0]).offerId).toBe(offerId);
    // A saved trip has no use for all the others.
    expect(booking.itinerary.journeys[0].flightList).toBeUndefined();
  });

  it('tracks a price for people who are signed in, and stops when told', async () => {
    const { call } = await start();
    const plan = (await call('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
    expect((await call('POST', '/account/watches', { itineraryId: plan.id })).status).toBe(401);
    await call('POST', '/account/sign-up', { email: 'a@example.com', password: 'correct horse battery' });
    const { watches } = (await call('POST', '/account/watches', { itineraryId: plan.id })).body;
    expect(watches).toHaveLength(1);
    expect(watches[0].now).toEqual(lowestOf(plan.journeys[0]!.flightList!)!.fareInDisplayCurrency);
    // The same trip again is the same watch.
    expect((await call('POST', '/account/watches', { itineraryId: plan.id })).body.watches).toHaveLength(1);
    expect((await call('DELETE', `/account/watches/${watches[0].id}`)).body.watches).toEqual([]);
  });

  it('emails a drop once, and only to a confirmed address', async () => {
    const { call, accounts, planner, mailer, sent, factor } = await start();
    const plan = (await call('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
    await call('POST', '/account/sign-up', { email: 'b@example.com', password: 'correct horse battery' });
    await call('POST', '/account/watches', { itineraryId: plan.id });
    sent.length = 0;
    const real = Date.now();
    /** The daily check, so many days after today. */
    const dayAfter = async (days: number) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(real + days * 86_400_000);
      try { return await checkDaily({ accounts, planner, mailer }, 60_000); } finally { clock.mockRestore(); }
    };
    // It was looked up a moment ago.
    expect(await dayAfter(0)).toBe(0);
    factor.now = 0.8;
    expect(await dayAfter(1)).toBe(1);
    const [watch] = (await call('GET', '/account/watches')).body.watches;
    expect(watch.now.amountMinor).toBeLessThan(watch.first.amountMinor);
    expect(sent).toHaveLength(0);
    await accounts.confirm((await accounts.byEmail('b@example.com'))!.id);
    await dayAfter(2);
    expect(sent.map((m) => m.to)).toEqual(['b@example.com']);
    expect(sent[0]!.subject).toContain('Empire State Building to 10 Downing Street');
    await dayAfter(3);
    expect(sent).toHaveLength(1);
    factor.now = 0.5;
    await dayAfter(4);
    expect(sent).toHaveLength(2);
  });

  it('lets only the scheduler start the daily check', async () => {
    const [without, { call }] = await Promise.all([start(), start('a-long-secret')]);
    expect((await without.call('GET', '/cron/prices')).status).toBe(404);
    expect((await call('GET', '/cron/prices')).status).toBe(401);
    expect((await call('GET', '/cron/prices', undefined, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect(await call('GET', '/cron/prices', undefined, { Authorization: 'Bearer a-long-secret' })).toEqual({ status: 200, body: { checked: 0 } });
    expect([(await without.call('GET', '/config')).body.dailyPrices, (await call('GET', '/config')).body.dailyPrices]).toEqual([false, true]);
  });
});
