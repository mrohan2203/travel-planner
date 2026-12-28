import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { Booking, Itinerary, Money, Offer, SegmentReport } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent, segmentsOf } from '../src/booking/bookingAgent.ts';
import { bookingLinks } from '../src/booking/bookingLinks.ts';
import { currentStep, heldBookings, openChecklist, reportSegment } from '../src/booking/checklist.ts';
import { Store } from '../src/booking/store.ts';
import { AIRLINE_SITES } from '../src/data/airlineSites.ts';
import { RAIL_SITES } from '../src/data/bookingSites.ts';
import { railOperator, RAIL_NETWORKS } from '../src/data/stations.ts';
import { airlineByCode } from '../src/data/world.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { createProviders } from '../src/providers/registry.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const offerFor = async (mode: Offer['mode'], ...places: Parameters<typeof trip>) =>
  segmentsOf(await planTrip(trip(...places))).find((s) => s.mode === mode)!;
const stub = (extra: Partial<Offer>) => ({
  offerId: 'x', provider: 'x', serviceKey: 'x', serviceName: 'Taxi', departAt: '2027-02-04T14:05:00.000Z', arriveAt: '2027-02-04T15:05:00.000Z',
  distanceKm: 10, fare: { amountMinor: 1, currency: 'EUR' }, quote: { kind: 'estimate', note: '' }, ...extra,
}) as Offer;
const place = (label: string, countryCode: string, timeZone: string, lat = 50, lon = 10) => ({ label, countryCode, timeZone, lat, lon, kind: 'address' as const });

describe('booking links', () => {
  it('opens Uber with both addresses, and a cab search where Uber does not run', async () => {
    const cab = stub({ mode: 'cab', from: place('1 High St & Co', 'US', 'America/Chicago', 32.9, -96.8), to: place('Airport', 'US', 'America/Chicago', 32.8, -97) });
    const [uber] = bookingLinks(cab, { uberClientId: 'abc' });
    expect(JSON.parse(new URL(uber!.url).searchParams.get('drop[0]')!)).toEqual({ addressLine1: 'Airport', latitude: 32.8, longitude: -97 });
    const params = new URL(uber!.appUrl!).searchParams;
    expect(uber!.appUrl).toMatch(/^https:\/\/m\.uber\.com\/ul\/\?/);
    expect(uber!.url + uber!.appUrl).not.toContain('+');
    expect(Object.fromEntries(params)).toMatchObject({
      client_id: 'abc', action: 'setPickup', 'pickup[latitude]': '32.900000', 'pickup[formatted_address]': '1 High St & Co', 'dropoff[longitude]': '-97.000000',
    });
    expect(new URL(bookingLinks(cab)[0]!.appUrl!).searchParams.has('client_id')).toBe(false);
    expect(bookingLinks({ ...cab, from: place('A', 'SG', 'Asia/Singapore') }).map((l) => l.site)).toEqual(['Google Maps']);
  });

  const leg = (number: string, airline: string, departLocal: string, durationMin = 100) => ({
    number, airline, departLocal, arriveLocal: departLocal, durationMin, from: { code: 'DFW', name: '' }, to: { code: 'MAA', name: '' },
  });
  // 23:30 in Dallas is already the next day in UTC.
  const flying = (flights: ReturnType<typeof leg>[], extra: Partial<Offer> = {}) => bookingLinks(stub({
    mode: 'flight', flights, departAt: '2027-02-05T05:30:00.000Z',
    from: { ...place('Dallas', 'US', 'America/Chicago'), code: 'DFW' }, to: { ...place('Chennai', 'IN', 'Asia/Kolkata'), code: 'MAA' }, ...extra,
  }));
  const kiwi = { link: { url: 'https://kiwi.com/u/abc', label: '' }, quote: { kind: 'live' as const, note: '' } };
  const night = '2027-02-04T23:30';

  it("opens the airline's own site on the local date, and says which flight to pick", () => {
    const [qatar, ...rest] = flying([leg('QR 730', 'Qatar Airways', night), leg('QR 528', 'Qatar Airways', '2027-02-06T02:00')]);
    expect(rest).toEqual([]);
    expect(qatar!.site).toBe('Qatar Airways');
    expect(Object.fromEntries(new URL(qatar!.url).searchParams)).toMatchObject({ fromStation: 'DFW', toStation: 'MAA', departing: '2027-02-04', tripType: 'O' });
    expect(qatar!.opens).toContain('Pick QR 730 and QR 528.');
    expect(qatar!.opens).toContain('may not run that day');

    const live = flying([leg('QR 730', 'Qatar Airways', night)], kiwi);
    expect(live.map((l) => l.site)).toEqual(['Qatar Airways', 'Kiwi.com']);
    expect(live[0]!.opens).not.toContain('may not run');
  });

  it('gives the Lufthansa group the departure airport by name, so it cannot fall back to New York', () => {
    for (const [number, airline] of [['LH 439', 'Lufthansa'], ['LX 1', 'SWISS'], ['OS 1', 'Austrian Airlines']] as const) {
      expect(Object.fromEntries(new URL(flying([leg(number, airline, night)])[0]!.url).searchParams), airline).toMatchObject({
        OriginCode: 'DFW', DestinationCode: 'MAA', 'flightQuery.flightSegments[0].originCode.airport': 'Dallas (DFW)',
      });
    }
  });

  it('asks for the right number of people', () => {
    const party = { adults: 2, children: 1, infants: 1 };
    const site = (number: string, airline: string) => bookingLinks(stub({
      mode: 'flight', flights: [leg(number, airline, night)], from: { ...place('Dallas', 'US', 'America/Chicago'), code: 'DFW' }, to: { ...place('Chennai', 'IN', 'Asia/Kolkata'), code: 'MAA' },
    }), { party })[0]!;
    const qatar = site('QR 730', 'Qatar Airways');
    expect(Object.fromEntries(new URL(qatar.url).searchParams)).toMatchObject({ adults: '2', children: '1', infants: '1' });
    expect(qatar.opens).toContain('Check that it has 2 adults, 1 child, 1 infant.');
    // United's link has no place for a child.
    expect(site('UA 1', 'United Airlines').opens).toContain('Set 2 adults, 1 child, 1 infant.');
    const cab = stub({ mode: 'cab', from: place('A', 'US', 'America/Chicago'), to: place('B', 'US', 'America/Chicago') });
    expect(bookingLinks(cab, { party: { adults: 5, children: 0, infants: 0 } })[0]!.opens).toContain('You need 2 cars');
  });

  it("opens Kiwi.com's exact flight first when the airline's page would be empty", () => {
    expect(flying([leg('BA 192', 'British Airways', night)], kiwi).map((l) => l.site)).toEqual(['Kiwi.com', 'British Airways']);
    const [ba] = flying([leg('BA 192', 'British Airways', night)]);
    expect(ba).toMatchObject({ site: 'British Airways', url: 'https://www.britishairways.com/', opens: expect.stringContaining('cannot be opened with your trip filled in') });
  });

  it('keeps a trip on several airlines together', () => {
    const strangers = flying([leg('F9 10', 'Frontier Airlines', night), leg('EY 1', 'Etihad Airways', night, 700)], kiwi);
    expect(strangers).toEqual([{ site: 'Kiwi.com', url: kiwi.link.url, opens: expect.stringContaining('Frontier Airlines and Etihad Airways may not sell it as one ticket') }]);
    const partners = flying([leg('AA 10', 'American Airlines', night), leg('QR 1', 'Qatar Airways', night, 700)]);
    expect(partners.map((l) => l.site)).toEqual(['Qatar Airways']);
    expect(partners[0]!.opens).toContain('American Airlines and Qatar Airways together');
  });

  it('never opens Google Flights, and always has somewhere to book', () => {
    const [unlisted] = flying([leg('ZZ 1', 'Nobody Air', night)], { link: { url: 'https://www.google.com/travel/flights?q=x', label: '' } });
    expect(unlisted).toMatchObject({ site: 'Kiwi.com', url: 'https://www.kiwi.com/deep?from=DFW&to=MAA&departure=2027-02-04&lang=en' });
    for (const [code, { home, trip }] of Object.entries(AIRLINE_SITES)) {
      expect(airlineByCode(code), code).toBeDefined();
      const url = new URL(trip?.({ from: 'DFW', fromName: 'Dallas', to: 'MAA', date: '2027-02-04', party: { adults: 1, children: 0, infants: 0 } }) ?? home);
      expect(url.protocol).toBe('https:');
      if (trip) expect(decodeURIComponent(url.href), code).toMatch(/DFW.*MAA/);
    }
  });

  it('fills in a German train search, with the local time', () => {
    const [bahn] = bookingLinks(stub({
      mode: 'train', serviceName: 'Deutsche Bahn', from: place('Munich Hbf', 'DE', 'Europe/Berlin'), to: place('Berlin Hbf', 'DE', 'Europe/Berlin'),
    }));
    expect(Object.fromEntries(new URLSearchParams(new URL(bahn!.url).hash.slice(1)))).toMatchObject({ so: 'München Hbf', soid: 'O=München Hbf', zo: 'Berlin Hbf', hd: '2027-02-04T15:05:00' });
  });

  it('has a site for every train operator', () => {
    for (const network of RAIL_NETWORKS) {
      const stations = network.stations.map(([code, , countryCode]) => ({ code, countryCode }));
      for (const from of stations) for (const to of stations) {
        for (const name of railOperator(network, from, to).split(' and ')) expect(RAIL_SITES, name).toHaveProperty([name]);
      }
    }
  });

  it('adds a ticket page in cities that have one, and always the route', async () => {
    const dallas = (lat: number) => place('x', 'US', 'America/Chicago', lat, -96.85);
    expect(bookingLinks(stub({ mode: 'transit', from: dallas(32.8), to: dallas(32.9) })).map((l) => [l.site, l.sellsTickets])).toEqual([['DART', undefined], ['Google Maps', false]]);
    expect(bookingLinks(await offerFor('transit', 'newYork', 'brooklyn')).map((l) => l.site)).toEqual(['OMNY', 'Google Maps']);
    expect(bookingLinks(stub({ mode: 'transit', from: place('A', 'AT', 'Europe/Vienna'), to: place('B', 'AT', 'Europe/Vienna') })).map((l) => l.site)).toEqual(['Google Maps']);
  });
});

describe('booking on other sites', () => {
  const start = async () => {
    const booking = openChecklist(await planTrip(trip('newYork', 'london')));
    // Transit, flight, cab: the flight is booked first, then the rides in the order of travel.
    const [transit, flight, cab] = segmentsOf(booking.itinerary).map((s) => s.id) as [string, string, string];
    const report = (id: string, outcome: SegmentReport['outcome'], reference?: string, paid?: Money) => reportSegment(booking, id, { outcome, reference, paid });
    const statuses = () => booking.segments.map((s) => s.status);
    return { booking, transit, flight, cab, report, statuses };
  };

  it('takes one segment at a time, flights before rides', async () => {
    const { booking, transit, flight, cab, report, statuses } = await start();
    expect(booking).toMatchObject({ status: 'awaiting_traveler', totalFare: { amountMinor: 0 } });
    expect(booking.segments.map((s) => s.segmentId)).toEqual([flight, transit, cab]);
    expect(booking.segments.every((s) => s.status === 'to_book' && s.links!.length > 0 && !s.confirmationId)).toBe(true);
    expect([report(transit, 'booked'), report(cab, 'unavailable'), report(flight, 'booked', 'ABC123')]).toEqual([false, false, true]);
    expect(currentStep(booking)!.segmentId).toBe(transit);
    expect(booking).toMatchObject({ status: 'awaiting_traveler', segments: [{ confirmationId: 'ABC123' }, {}, {}] });
    report(transit, 'booked');
    report(cab, 'booked');
    expect(booking).toMatchObject({ status: 'marked_booked', totalFare: booking.itinerary.totalFare });
    expect(currentStep(booking)).toBeUndefined();
    // Undoing an earlier step makes it the current one again and keeps the others.
    report(flight, 'undo');
    expect(statuses()).toEqual(['to_book', 'marked_booked', 'marked_booked']);
    expect(currentStep(booking)!.segmentId).toBe(flight);
  });

  it('books both flights of a round trip before any ride', async () => {
    const booking = openChecklist(await planTrip(trip('newYork', 'london', { tripType: 'round-trip', returnDate: inDays(47) })));
    const modes = new Map(segmentsOf(booking.itinerary).map((s) => [s.id, s.mode]));
    expect(booking.segments.map((r) => modes.get(r.segmentId) === 'flight')).toEqual([true, true, false, false, false, false]);
  });

  it('counts what the traveller paid in place of its own price', async () => {
    const { booking, flight, report } = await start();
    report(flight, 'booked', 'ABC123');
    report(flight, 'booked', 'ABC123', { amountMinor: 54820, currency: 'USD' });
    expect(booking.totalFare).toEqual({ amountMinor: 54820, currency: 'USD' });
    const again = openChecklist({ ...booking.itinerary, held: heldBookings(booking) });
    expect(again.totalFare).toEqual({ amountMinor: 54820, currency: 'USD' });
    report(flight, 'undo');
    expect(booking.totalFare.amountMinor).toBe(0);
    expect(booking.segments[0]!.paid).toBeUndefined();
  });

  it('points out what to cancel when a segment is not available', async () => {
    const { booking, transit, flight, cab, report, statuses } = await start();
    report(flight, 'booked');
    report(transit, 'unavailable');
    expect(statuses()).toEqual(['to_cancel', 'failed', 'skipped']);
    expect(booking).toMatchObject({ status: 'needs_attention', failure: { segmentId: transit } });
    expect(report(cab, 'booked')).toBe(false);

    // A slip can be undone, and brings everything back.
    report(transit, 'undo');
    expect(statuses()).toEqual(['marked_booked', 'to_book', 'to_book']);
    expect(booking.failure).toBeUndefined();

    report(transit, 'unavailable');
    report(flight, 'cancelled');
    expect(booking).toMatchObject({ status: 'rolled_back', totalFare: { amountMinor: 0 } });
  });

  it('carries on in a new plan from what is already booked', async () => {
    const { booking, transit, flight, cab, report } = await start();
    report(flight, 'booked');
    report(transit, 'booked', 'BUS1');
    report(cab, 'unavailable');
    const held = heldBookings(booking);
    expect(held.map((h) => [h.segment.id, h.reference])).toEqual([[flight, undefined], [transit, 'BUS1']]);

    // The same plan again keeps both, so only the last step is left.
    const again = openChecklist({ ...booking.itinerary, held });
    expect(again.segments.map((s) => s.status)).toEqual(['marked_booked', 'marked_booked', 'to_book']);
    expect(again.segments[1]!.confirmationId).toBe('BUS1');
    expect(again).toMatchObject({ status: 'awaiting_traveler', totalFare: booking.totalFare });
    expect(again.leftovers).toBeUndefined();

    // A pickup at another time is another booking.
    const moved = structuredClone(booking.itinerary);
    moved.journeys[0]!.segments[0]!.departAt = '2030-01-01T00:00:00.000Z';
    const changed = openChecklist({ ...moved, held });
    expect(changed.segments.map((s) => s.status)).toEqual(['marked_booked', 'to_book', 'to_book']);
    expect(changed.leftovers!.map((h) => h.reference)).toEqual(['BUS1']);
    expect(heldBookings(changed)).toHaveLength(2);
    changed.leftovers![0]!.segment.id = 'old';
    expect(reportSegment(changed, 'old', { outcome: 'booked' })).toBe(false);
    expect(reportSegment(changed, 'old', { outcome: 'cancelled' })).toBe(true);
    expect(heldBookings(changed)).toHaveLength(1);
  });

  it('works through the API without a name or email, and re-plans', async () => {
    const providers = createProviders({});
    const app = createApp({
      geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers),
      store: new Store(), mockProviders: true, liveFlights: null, bookingMode: 'links',
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const post = async (path: string, body: unknown = {}) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    try {
      const planned = (await post('/itineraries', trip('newYork', 'london'))).body as Itinerary;
      const booking = (await post('/bookings', { itineraryId: planned.id })).body as Booking;
      // The web app opens this page as it starts the booking, so it has to be the first step's.
      expect(planned.firstSite).toMatchObject({ mode: 'flight', url: booking.segments[0]!.links![0]!.url });
      expect(booking).toMatchObject({ mode: 'links', status: 'awaiting_traveler' });
      expect(booking.traveler).toBeUndefined();
      const last = segmentsOf(planned).at(-1)!;
      expect((await post(`/bookings/${booking.id}/replan`)).status).toBe(409);
      expect((await post(`/bookings/${booking.id}/segments/none`, { outcome: 'booked' })).status).toBe(409);
      expect((await post(`/bookings/${booking.id}/segments/${last.id}`, { outcome: 'stolen' })).status).toBe(400);
      const [transit, flight] = segmentsOf(planned);
      for (const s of [flight!, transit!]) expect((await post(`/bookings/${booking.id}/segments/${s.id}`, { outcome: 'booked' })).status).toBe(200);
      expect((await post(`/bookings/${booking.id}/segments/${last.id}`, { outcome: 'unavailable' })).body.status).toBe('needs_attention');
      const replanned = (await post(`/bookings/${booking.id}/replan`)).body as Itinerary;
      expect(replanned.avoidedServices).toEqual([last.serviceKey]);
      expect(replanned.firstSite!.mode).toBe(last.mode);
      const next = (await post('/bookings', { itineraryId: replanned.id })).body as Booking;
      expect(next.segments.map((s) => s.status)).toEqual(['marked_booked', 'marked_booked', 'to_book']);
    } finally {
      server.close();
    }
  });
});
