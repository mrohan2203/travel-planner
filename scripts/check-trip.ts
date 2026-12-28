/**
 * Takes one trip through the app from start to end, the way a traveller would: addresses, live fares, a flight and
 * cabs, the simulated checkout, and the emails. Stops with an error when something is not right.
 *
 *   npm run check:trip                             saves the emails in data/check
 *   npm run check:trip -- --send you@example.com   sends them, with the mail settings in .env
 *
 * It starts the real app on a spare port, with trips and accounts in memory, so nothing is left behind.
 */
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { formatDate, formatMoney, formatTime, MODE_LABEL, placeName, QUOTE_LABEL } from '../shared/format.ts';
import type { Booking, GeocodeResult, Itinerary, Segment } from '../shared/types.ts';
import { Accounts } from '../server/src/account/accounts.ts';
import { createMailer } from '../server/src/account/mailer.ts';
import { hashPassword } from '../server/src/account/passwords.ts';
import { Store } from '../server/src/booking/store.ts';
import { FileDatabase } from '../server/src/database/fileDatabase.ts';
import { appFrom } from '../server/src/settings.ts';
import { distanceKm } from '../server/src/util/geo.ts';

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
if (existsSync(root('.env'))) process.loadEnvFile(root('.env'));

const { values: options } = parseArgs({ options: {
  from: { type: 'string', default: '7575 Frankford Rd, Dallas' },
  to: { type: 'string', default: 'Appaswamy Trellis, Chennai' },
  date: { type: 'string', default: '2027-02-01' },
  /** The earliest time to leave. The morning flights to Chennai need an early start. */
  start: { type: 'string', default: '05:00' },
  'cabin-bags': { type: 'string', default: '1' },
  'checked-bags': { type: 'string', default: '2' },
  name: { type: 'string', default: 'Test Traveller' },
  send: { type: 'string' },
} });

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Not right: ${what}`);
  console.log(`  ok  ${what}`);
}

const mailer = createMailer(options.send ? process.env : {}, options.send ? undefined : root('data/check'));
if (!mailer) throw new Error('Set SMTP_HOST, SMTP_USER and SMTP_PASSWORD in .env to send emails.');
const email = options.send ?? 'traveller@example.com';

// The account is made here, already confirmed, because whoever runs this chose the address.
const accounts = await Accounts.open(new FileDatabase(':memory:'));
const user = await accounts.create(email, await hashPassword(crypto.randomUUID()));
await accounts.confirm(user!.id);
const cookie = `session=${await accounts.startSession(user!.id)}`;

const app = appFrom({ ...process.env, BOOKING_MODE: 'links' }, { store: new Store(), accounts, mailer });
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));

async function call<T>(path: string, body?: unknown, expected = [200, 201]): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json() as T & { error?: { message: string } };
  if (!expected.includes(response.status)) throw new Error(`${path} answered ${response.status}. ${data.error?.message ?? ''}`);
  return data;
}

const place = async (text: string) => {
  const { results: [found] } = await call<{ results: GeocodeResult[] }>(`/geocode?q=${encodeURIComponent(text)}`);
  if (!found) throw new Error(`No address was found for "${text}".`);
  return { label: found.label, lat: found.lat, lon: found.lon, countryCode: found.countryCode };
};
const parts = (trip: Itinerary): Segment[] => trip.journeys.flatMap((j) => j.segments);

try {
  console.log('Addresses');
  const [origin, destination] = [await place(options.from), await place(options.to)];
  console.log(`  ${origin.label} to ${destination.label}`);

  console.log('Live fares');
  const bags = { cabin: Number(options['cabin-bags']), checked: Number(options['checked-bags']) };
  let trip = await call<Itinerary>('/itineraries', {
    origin, destination, tripType: 'one-way', departDate: options.date, earliestTime: options.start, currency: 'USD', travellers: { adults: 1, children: 0, infants: 0 }, bags,
  });
  // The app's order is the best overall first. Of those, take one that lands at the airport nearest to the door.
  const flights = trip.journeys[0]!.flightList ?? [];
  const nearest = Math.min(...flights.map((f) => distanceKm(f.to, destination)));
  const flight = flights.find((f) => distanceKm(f.to, destination) === nearest);
  if (!flight) throw new Error('No flight was found.');
  trip = await call<Itinerary>(`/itineraries/${trip.id}/pick`, { direction: 'outbound', offerId: flight.offerId });

  // Cabs at both ends.
  for (const s of parts(trip)) if (s.mode === 'transit' && s.alternative?.mode === 'cab') trip = await call<Itinerary>(`/itineraries/${trip.id}/switch`, { segmentId: s.id });
  const segments = parts(trip);
  for (const s of segments) {
    console.log(`  ${MODE_LABEL[s.mode]}, ${s.serviceName}: ${placeName(s.from)} ${formatDate(s.departAt, s.from, 'en-US')} ${formatTime(s.departAt, s.from, 'en-US')} to ${placeName(s.to)} ${formatDate(s.arriveAt, s.to, 'en-US')} ${formatTime(s.arriveAt, s.to, 'en-US')}, ${formatMoney(s.fareInDisplayCurrency, 'en-US')} (${QUOTE_LABEL[s.quote.kind]})`);
  }
  console.log(`  Grand total ${formatMoney(trip.totalFare, 'en-US')}`);
  const flown = segments.find((s) => s.mode === 'flight');
  check(segments.map((s) => s.mode).join() === 'cab,flight,cab', 'the trip is a cab, a flight and a cab');
  check(flown?.quote.kind === 'live', 'the flight has a live price');
  check((flown?.bags?.cabin ?? 0) >= bags.cabin && (flown?.bags?.checked ?? 0) >= bags.checked, `the flight's price includes ${bags.cabin} cabin and ${bags.checked} checked bags`);
  check(segments.reduce((total, s) => total + s.fareInDisplayCurrency.amountMinor, 0) === trip.totalFare.amountMinor, 'the parts add up to the grand total');

  console.log('Checkout');
  const pay = (card: string) => ({ name: options.name, card, total: trip.totalFare, locale: 'en-US' });
  await call(`/itineraries/${trip.id}/checkout`, pay('visa-declined'), [402]);
  check(true, 'the declined test card is declined');
  const booking = await call<Booking>(`/itineraries/${trip.id}/checkout`, pay('visa-approved'));
  check(booking.status === 'confirmed' && booking.payment?.status === 'paid', `the test payment went through, ${booking.payment?.id}`);
  check(booking.payment!.amount.amountMinor === trip.totalFare.amountMinor, 'the payment is the grand total');

  console.log(options.send ? `Emails sent to ${email}` : 'Emails saved in data/check');
  for (const e of booking.emails ?? []) console.log(`  ${e.sentAt ? 'ok ' : 'NOT SENT'} ${e.subject}`);
  check(booking.emails?.length === segments.length + 2 && booking.emails.every((e) => e.sentAt), `all ${segments.length + 2} emails went out: payment, whole trip, and one for each part`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  server.close();
  accounts.close();
}
