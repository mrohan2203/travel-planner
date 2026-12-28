import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '../../shared/types.ts';
import { airportByCode, airportPlace, airlineByCode, scheduledFlights, seasonOf } from '../src/data/world.ts';
import { stopChecks } from '../src/planner/stopChecks.ts';
import { KiwiProvider } from '../src/providers/live/kiwi.ts';
import { EstimatedFlightProvider } from '../src/providers/mock/flight.ts';
import { createProviders, LIVE_DEFAULTS } from '../src/providers/registry.ts';

const airport = (code: string): Place => airportPlace(airportByCode(code)!);
const pair = (from: string, to: string) => ({ from: airport(from), to: airport(to) });
/** A Wednesday in winter time, when New York is 5 hours behind UTC. */
const DAY = '2027-02-10';
const query = { pairs: [pair('JFK', 'LHR'), pair('EWR', 'LHR')], departAfter: `${DAY}T11:30:00.000Z` };

const flight = (number: string, from: string, to: string, leaves: string, lands: string, minutes = 420) => ({
  from, to, toName: `${to} airport`, departureTime: `${DAY}T${leaves}:00`, arrivalTime: `${DAY}T${lands}:00`,
  durationSeconds: minutes * 60, carrier: number.slice(0, 2), carrierName: 'Some Airline', flightNumber: number,
});
const found = (price: number, ...segments: ReturnType<typeof flight>[]) => ({
  price, bookingUrl: 'https://kiwi.com/u/abc', baggage: { cabinBag: 1, checkedBag: 0 }, outbound: { segments },
});
const direct = found(335.4, flight('B61107', 'JFK', 'LHR', '09:33', '21:40'));
const viaBoston = found(290, flight('B6618', 'JFK', 'BOS', '08:00', '09:19', 79), flight('KL1620', 'BOS', 'LHR', '11:25', '23:10'));

/** Answers like mcp.kiwi.com does: JSON-RPC inside an event stream. */
const reply = (itineraries: unknown[], extra: object = {}) =>
  `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { currency: 'USD', itineraries, ...extra } } })}\n\n`;
const answers = (...bodies: string[]) => {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => new Response(bodies[Math.min(mock.mock.calls.length, bodies.length) - 1]));
  vi.stubGlobal('fetch', mock);
  return mock;
};
const asked = (mock: ReturnType<typeof answers>, call: number) => JSON.parse(mock.mock.calls[call]![1].body as string).params.arguments;
const kiwi = () => new KiwiProvider(new EstimatedFlightProvider());

/** Waits between tries take no time here. */
beforeEach(() => {
  const real = setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => real(run, 0)) as typeof setTimeout);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Kiwi.com fares', () => {
  it('reads flight numbers, prices, local times and bags', async () => {
    const mock = answers(reply([direct]), reply([direct]), reply([direct]), reply([direct, viaBoston]));
    const offers = await kiwi().search(query);
    expect(offers.map((o) => [o.serviceName, o.fare.amountMinor, o.departAt])).toEqual([
      ['JetBlue Airways B6 1107', 33540, `${DAY}T14:33:00.000Z`],
      ['JetBlue Airways and KLM B6 618, KL 1620', 29000, `${DAY}T13:00:00.000Z`],
    ]);
    expect(offers[0]).toMatchObject({
      quote: { kind: 'live' }, timing: { kind: 'live' }, link: { url: 'https://kiwi.com/u/abc', label: 'See this flight on Kiwi.com' },
    });
    expect(offers[0]!.facts).toEqual([{ label: 'Cabin', value: 'Economy' }, { label: 'Bags', value: '1 cabin bag' }]);
    expect(offers[0]!.flights).toEqual([{
      airline: 'JetBlue Airways', number: 'B6 1107', aircraft: { names: ['Airbus A321neo'], basis: 'usual' },
      from: { code: 'JFK', name: airport('JFK').label }, to: { code: 'LHR', name: airport('LHR').label },
      departLocal: `${DAY}T09:33`, arriveLocal: `${DAY}T21:40`, durationMin: 420,
    }]);
    expect(offers[1]!.flights!.map((f) => [f.number, f.to.code, f.layoverMin])).toEqual([['B6 618', 'BOS', 126], ['KL 1620', 'LHR', undefined]]);
    expect(offers[1]!.facts!.map((f) => f.label)).toContain('Different airlines');
    expect(asked(mock, 0)).toEqual({
      flyFrom: 'EWR,JFK', flyTo: 'LHR', departureDate: '10/02/2027', currency: 'USD', dtime_from: 6, sort: 'quality', max_sector_stopovers: 0,
    });
    expect(asked(mock, 1)).toMatchObject({ max_sector_stopovers: 2, allow_self_transfer: false });
    expect(asked(mock, 2)).toMatchObject({ max_sector_stopovers: 2, allow_self_transfer: false, sort: 'price' });
    expect(asked(mock, 3).max_sector_stopovers).toBe(2);
    expect(asked(mock, 3)).not.toHaveProperty('allow_self_transfer');
  });

  it('asks for everyone, with the bags of each', async () => {
    const mock = answers(reply([{ ...direct, baggage: { cabinBag: 3, checkedBag: 2 } }]));
    const [offer] = await kiwi().search({ ...query, travellers: { adults: 2, children: 1, infants: 1 }, bags: { cabin: 1, checked: 1 } });
    expect(asked(mock, 0)).toMatchObject({
      adults: 2, children: 1, infants: 1, adults_hand_bags: [1, 1], children_hand_bags: [1], adults_hold_bags: [1, 1], children_hold_bags: [1],
    });
    // Two checked bags for three seats is not one each.
    expect(offer!.bags).toEqual({ cabin: 1, checked: 0 });
    expect(offer!.facts).toContainEqual({ label: 'Bags', value: '3 cabin bags, 2 checked bags in all' });
  });

  it('remembers an answer, unless a fresh one is wanted', async () => {
    const mock = answers(reply([direct]));
    const source = kiwi();
    await source.search(query);
    const calls = mock.mock.calls.length;
    await source.search(query);
    expect(mock.mock.calls.length).toBe(calls);
    await source.search({ ...query, fresh: true });
    expect(mock.mock.calls.length).toBe(calls * 2);
  });

  it('says when the seller is probably not the airline flying', async () => {
    answers(reply([found(400, flight('KL2503', 'JFK', 'LHR', '09:35', '21:40'))]));
    expect((await kiwi().search(query))[0]!.flights![0]).toMatchObject({
      airline: 'KLM', number: 'KL 2503', flownBy: 'JetBlue Airways', aircraft: { names: ['Airbus A321neo'], basis: 'usual' },
    });
  });

  it('drops results that change airports or have no price', async () => {
    const hop = found(100, flight('B6618', 'JFK', 'BOS', '08:00', '09:19', 79), flight('B61620', 'PVD', 'LHR', '11:25', '23:10'));
    answers(reply([hop, { ...direct, price: undefined }, direct]));
    expect((await kiwi().search(query)).map((o) => o.serviceName)).toEqual(['JetBlue Airways B6 1107']);
  });

  it('adds recorded direct flights, as estimates, when it lists none', async () => {
    answers(reply([viaBoston]));
    const offers = await kiwi().search(query);
    const ba = offers.find((o) => o.serviceName === 'British Airways BA 178')!;
    expect(ba.quote).toMatchObject({ kind: 'estimate', note: expect.stringContaining('Kiwi.com does not list this direct flight.') });
    expect(offers.filter((o) => o.quote.kind === 'live')).toHaveLength(1);
  });

  it.each([
    ['an outage', () => new Response('no', { status: 503 })],
    ['a refusal', () => new Response(reply([], { error: 'Too many requests' }))],
    ['nonsense', () => new Response('<html>')],
  ])('falls back to labelled estimates after %s', async (_name, response) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => response()));
    const offers = await kiwi().search(query);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.quote.kind === 'estimate' && o.quote.liveFailed && o.quote.note.startsWith('Live fares could not be loaded.'))).toBe(true);
  });

  it('asks again after a brief fault, but not after a refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const flaky = vi.fn()
      .mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))
      .mockImplementation(async () => new Response(reply([direct])));
    vi.stubGlobal('fetch', flaky);
    expect((await kiwi().search(query))[0]!.quote.kind).toBe('live');

    const refusing = vi.fn(async () => new Response('slow down', { status: 429 }));
    vi.stubGlobal('fetch', refusing);
    const [offer] = await kiwi().search(query);
    expect(offer!.quote.note).toContain('Kiwi.com answered 429.');
    // Once for each of the four searches, and none of them again.
    expect(refusing).toHaveBeenCalledTimes(4);
  });

  it('keeps asking when Kiwi.com says something went wrong', async () => {
    const mock = answers(reply([], { error: 'Something went wrong.' }), reply([], { error: 'Something went wrong.' }), reply([direct]));
    expect((await kiwi().search(query))[0]!.quote.kind).toBe('live');
    expect(mock).toHaveBeenCalledTimes(6);
  });

  it('sends at most four searches at once', async () => {
    let [running, most] = [0, 0];
    vi.stubGlobal('fetch', vi.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      return new Response(reply([direct]));
    }));
    await Promise.all(['2027-02-10', '2027-02-11', '2027-02-12'].map((day) => kiwi().search({ ...query, departAfter: `${day}T11:30:00.000Z` })));
    expect(most).toBe(4);
  });

  describe('the lowest price of each day', () => {
    const on = (day: string, price: number, leaves = '09:33') => {
      const f = flight('B61107', 'JFK', 'LHR', leaves, '21:40');
      return found(price, { ...f, departureTime: `${day}T${leaves}:00`, arrivalTime: `${day}T21:40:00` });
    };
    const days = ['2027-02-10', '2027-02-11', '2027-02-12'];
    const lowest = (extra: object = {}) => kiwi().lowestByDay({ pairs: query.pairs, dates: days, notBefore: 8 * 60, ...extra });

    it('takes the days one search leaves out from searches of their own', async () => {
      const mock = answers(reply([on(days[0]!, 300), on(days[0]!, 310), on(days[2]!, 250), on(days[2]!, 90, '07:10')]), reply([]));
      // 07:10 is before the traveller can be there.
      expect(await lowest()).toEqual({ [days[0]!]: { amountMinor: 30000, currency: 'USD' }, [days[1]!]: null, [days[2]!]: { amountMinor: 25000, currency: 'USD' } });
      expect(mock).toHaveBeenCalledTimes(2);
      expect(asked(mock, 0)).toMatchObject({ departureDate: '10/02/2027', departureDateTo: '12/02/2027', sort: 'price', allow_self_transfer: false });
      expect(asked(mock, 1)).toMatchObject({ departureDate: '11/02/2027' });
    });

    it('leaves out a day that was not answered, and fails when none was', async () => {
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
        ((init.body as string).includes('departureDateTo') ? new Response(reply([on(days[0]!, 300)])) : new Response('no', { status: 403 }))));
      expect(Object.keys(await lowest())).toEqual([days[0]]);
      vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 403 })));
      await expect(lowest()).rejects.toThrow('Kiwi.com answered 403.');
    });
  });

  it('tells trips on one ticket from those that may need two', async () => {
    const only = (oneTicket: object[]) => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
      new Response((init.body as string).includes('allow_self_transfer') ? reply(oneTicket) : reply([direct, viaBoston]))));
    const trip = async () => (await kiwi().search(query)).filter((o) => o.quote.kind === 'live');
    only([viaBoston]);
    const sold = (await trip()).find((o) => o.flights!.length > 1)!;
    expect(sold.oneTicket).toBe(true);
    expect(sold.facts).toContainEqual({ label: 'Tickets', value: 'One for the whole trip' });
    expect(stopChecks(sold)[0]!.separateTickets).toBe(false);
    only([direct]);
    const [nonstop, split] = await trip();
    expect(nonstop!.oneTicket).toBeUndefined();
    expect(stopChecks(split!)[0]!.separateTickets).toBe(true);
  });

  it('uses the search with changes when the direct one fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
      new Response((init.body as string).includes('"max_sector_stopovers":0') ? reply([], { error: 'Something went wrong.' }) : reply([viaBoston]))));
    expect((await kiwi().search(query)).filter((o) => o.quote.kind === 'live').map((o) => o.serviceName)).toEqual(['JetBlue Airways and KLM B6 618, KL 1620']);
  });

  it('keeps the direct flights when the search with changes fails', async () => {
    const mock = vi.fn(async () => (mock.mock.calls.length === 1 ? new Response(reply([direct])) : new Response('no', { status: 503 })));
    vi.stubGlobal('fetch', mock);
    expect((await kiwi().search(query)).map((o) => [o.serviceName, o.quote.kind])).toEqual([['JetBlue Airways B6 1107', 'live']]);
  });

  describe('the first flights', () => {
    const byPrice = (init: RequestInit) => (init.body as string).includes('"sort":"price"');

    it('come from the best and the cheapest on one ticket only', async () => {
      const mock = answers(reply([direct, viaBoston]));
      const offers = (await kiwi().search({ ...query, effort: 'few' })).filter((o) => o.quote.kind === 'live');
      expect(offers.map((o) => o.oneTicket)).toEqual([undefined, true]);
      expect(mock).toHaveBeenCalledTimes(2);
      expect([asked(mock, 0), asked(mock, 1)]).toMatchObject([{ sort: 'quality', allow_self_transfer: false }, { sort: 'price', allow_self_transfer: false }]);
    });

    it('do not wait for a search that takes long, whose answer is used later', async () => {
      let finish = () => {};
      const slow = new Promise<void>((resolve) => { finish = resolve; });
      const mock = vi.fn(async (_url: string, init: RequestInit) => {
        if (byPrice(init)) await slow;
        return new Response(reply([byPrice(init) ? viaBoston : direct]));
      });
      vi.stubGlobal('fetch', mock);
      const source = kiwi();
      expect((await source.search({ ...query, effort: 'first' })).map((o) => o.serviceName)).toEqual(['JetBlue Airways B6 1107']);
      finish();
      expect((await source.search({ ...query, effort: 'few' })).map((o) => o.flights!.length).sort()).toEqual([1, 2]);
      expect(mock).toHaveBeenCalledTimes(2);
    });

    it('have no estimates among them, because live direct flights can still come', async () => {
      answers(reply([viaBoston]));
      expect((await kiwi().search({ ...query, effort: 'first' })).map((o) => o.quote.kind)).toEqual(['live']);
      expect((await kiwi().search({ ...query, effort: 'few' })).map((o) => o.quote.kind)).toContain('estimate');
    });

    it('come from every search when nothing is sold on one ticket', async () => {
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(reply((init.body as string).includes('allow_self_transfer') ? [] : [viaBoston]))));
      expect((await kiwi().search({ ...query, effort: 'first' })).some((o) => o.quote.kind === 'live' && o.flights!.length === 2)).toBe(true);
    });
  });

  it('does not search for direct flights where no airline is known to fly them', async () => {
    const mock = answers(reply([]));
    await kiwi().search({ pairs: [pair('DFW', 'MAA')], departAfter: `${DAY}T18:00:00.000Z` });
    expect(mock.mock.calls.map((_, i) => asked(mock, i).max_sector_stopovers)).not.toContain(0);
  });

  it('lets a search that someone is waiting for go first', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      order.push(JSON.parse(init.body as string).params.arguments.departureDate);
      await new Promise((resolve) => setImmediate(resolve));
      return new Response(reply([direct]));
    }));
    vi.mocked(setTimeout).mockRestore();
    const source = kiwi();
    await Promise.all([
      source.search({ ...query, effort: 'few' }),
      source.search({ ...query, departAfter: '2027-02-11T11:30:00.000Z', effort: 'few', background: true }),
    ]);
    expect(order.slice(0, 2)).toEqual(['10/02/2027', '10/02/2027']);
  });

  it('is what the app uses unless a setting or key says otherwise', () => {
    const name = (env: NodeJS.ProcessEnv) => createProviders(env, {}, LIVE_DEFAULTS).flight.name;
    expect(name({})).toBe('Kiwi.com');
    expect(name({ SERPAPI_API_KEY: 'x', FLIGHT_PROVIDER: 'google' })).toBe('Google Flights');
    // The key by itself only turns on the check of airline prices.
    expect(name({ SERPAPI_API_KEY: 'x' })).toBe('Kiwi.com');
    expect(createProviders({ FLIGHT_PROVIDER: 'mock' }, {}, LIVE_DEFAULTS).flight.live).toBe(false);
  });
});

describe('recorded timetable', () => {
  it('changes season on the last Sundays of March and October', () => {
    expect(['2027-03-27', '2027-03-28', '2027-10-30', '2027-10-31'].map((d) => seasonOf(`${d}T12:00:00Z`)))
      .toEqual(['winter', 'summer', 'summer', 'winter']);
  });

  it('knows real flights', () => {
    expect(airlineByCode('BA')).toBe('British Airways');
    const ba = scheduledFlights('JFK', 'LHR', `${DAY}T12:00:00Z`).find((f) => f.number === 'BA 178')!;
    expect(ba.departs).toBeGreaterThan(7 * 60);
    expect(ba.departs).toBeLessThan(9 * 60);
    expect(ba.aircraft).toEqual(['Boeing 777-200']);
    expect(scheduledFlights('JFK', 'JFK', `${DAY}T12:00:00Z`)).toEqual([]);
  });

  it('leaves out cargo flights', () => {
    // Lufthansa Cargo's Boeing 777F between Frankfurt and Chennai.
    expect(scheduledFlights('FRA', 'MAA', `${DAY}T12:00:00Z`).map((f) => f.number)).toEqual(['LH 758']);
  });

  it('gives each flight its own local times and layover', async () => {
    const offers = await new EstimatedFlightProvider().search({ pairs: [pair('DAL', 'MAA'), pair('DFW', 'MAA')], departAfter: '2027-01-01T06:00:00.000Z' });
    expect(offers.length).toBeGreaterThan(0);
    // Love Field has no airline that sells through to Chennai, so nothing leaves from there.
    expect(offers.every((o) => o.from.code === 'DFW')).toBe(true);
    for (const { flights, departAt, arriveAt } of offers) {
      const total = flights!.reduce((sum, f) => sum + f.durationMin + (f.layoverMin ?? 0), 0);
      expect(total).toBe((Date.parse(arriveAt) - Date.parse(departAt)) / 60_000);
      expect(Date.parse(`${flights!.at(-1)!.arriveLocal}Z`) - Date.parse(arriveAt)).toBe(5.5 * 3_600_000);
      expect(flights!.at(-1)!.layoverMin).toBeUndefined();
    }
  });

  it('offers a flight only on the weekdays it was recorded', async () => {
    const provider = new EstimatedFlightProvider();
    const offers = await provider.search({ pairs: [pair('JFK', 'LHR')], departAfter: query.departAfter });
    const recorded = offers.filter((o) => o.timing!.kind === 'recorded' && o.flights!.length === 1);
    expect(recorded.length).toBeGreaterThan(5);
    for (const offer of recorded) {
      const local = new Date(Date.parse(offer.departAt) - 5 * 3_600_000);
      const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
      const day = 1 << ((local.getUTCDay() + 6) % 7);
      expect(scheduledFlights('JFK', 'LHR', offer.departAt).some((f) => f.departs === minute && f.days & day)).toBe(true);
      expect(offer.quote.kind).toBe('estimate');
    }
  });
});
