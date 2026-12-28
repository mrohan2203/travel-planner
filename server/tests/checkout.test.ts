/** The simulated checkout: test cards, the grand total, and an email for each part. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCard, TEST_CARDS } from '../../shared/testCards.ts';
import type { Booking, Itinerary } from '../../shared/types.ts';
import { Accounts } from '../src/account/accounts.ts';
import { MailError, type Message } from '../src/account/mailer.ts';
import { createApp } from '../src/app.ts';
import { BookingAgent, segmentsOf } from '../src/booking/bookingAgent.ts';
import { Store } from '../src/booking/store.ts';
import { FileDatabase } from '../src/database/fileDatabase.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { createProviders } from '../src/providers/registry.ts';
import { makePlanner, trip } from './helpers.ts';

const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); vi.restoreAllMocks(); });

async function start({ confirmed = true, failFlight = false, mailFails = 0 } = {}) {
  const sent: Message[] = [];
  let failures = mailFails;
  const mailer = { kind: 'smtp' as const, send: async (m: Message) => { if (sent.length === 2 && failures-- > 0) throw new MailError('no'); sent.push(m); } };
  const providers = createProviders({});
  if (failFlight) vi.spyOn(providers.flight, 'book').mockRejectedValue(new Error('sold out'));
  const accounts = await Accounts.open(new FileDatabase(':memory:'));
  const signIn = async (email: string) => {
    const user = (await accounts.create(email, 'x'))!;
    if (confirmed) await accounts.confirm(user.id);
    return `session=${await accounts.startSession(user.id)}`;
  };
  const cookie = await signIn('ana@example.com');
  const store = new Store();
  const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers, { maxAttempts: 1 }), store, mockProviders: true, liveFlights: null, bookingMode: 'links', accounts, mailer });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const post = async (path: string, body: unknown, as = cookie) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: as }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const plan = (await post('/itineraries', { ...trip('newYork', 'london'), cardFeePercent: 3 })).body as Itinerary;
  const pay = (change = {}, as?: string) => post(`/itineraries/${plan.id}/checkout`, { name: 'Ana <b>', card: 'visa-approved', total: plan.totalFare, locale: 'en-US', ...change }, as);
  return { post, plan, pay, sent, store, signIn };
}

describe('the simulated checkout', () => {
  it('charges the grand total and sends the payment, the whole trip and each part', async () => {
    const { plan, pay, sent } = await start();
    const { status, body } = await pay() as { status: number; body: Booking };
    const parts = segmentsOf(plan).filter((s) => s.mode !== 'walk');
    expect([status, body.status, body.payment!.status]).toEqual([201, 'confirmed', 'paid']);
    expect([body.payment!.amount, body.totalFare]).toEqual([plan.totalFare, plan.totalFare]);
    expect(body.emails!.map((e) => [e.kind, e.segmentId])).toEqual([['payment', undefined], ['ticket', undefined], ...parts.map((s) => ['segment', s.id])]);
    expect(sent).toHaveLength(parts.length + 2);
    for (const m of sent) {
      expect(m.to).toBe('ana@example.com');
      expect(m.subject).toMatch(/^Test booking: /);
      for (const content of [m.text, m.html!]) expect(content).toContain('This is a simulation.');
      expect(m.html).not.toContain('Ana <b>');
    }
    for (const r of body.segments) if (r.confirmationId) expect(r.confirmationId).toMatch(/^TEST-/);
  });

  it('pays once however often Pay is pressed', async () => {
    const { pay, sent } = await start();
    const [a, b] = await Promise.all([pay(), pay()]);
    const again = await pay();
    expect(a.body.id).toBe(b.body.id);
    expect(again.body.id).toBe(a.body.id);
    expect(sent.filter((m) => /payment/.test(m.subject))).toHaveLength(1);
  });

  it('refuses the declined card, a card number, another total and strangers, and saves nothing', async () => {
    const { plan, pay, sent, store, signIn } = await start();
    expect((await pay({ card: 'visa-declined' })).body.error).toMatchObject({ code: 'CARD_DECLINED', field: 'number' });
    expect((await pay({ card: '4111111111111111' })).status).toBe(400);
    expect((await pay({ number: '4111111111111111' })).status).toBe(400);
    expect((await pay({ total: { ...plan.totalFare, amountMinor: 1 } })).body.error.code).toBe('PRICE_CHANGED');
    expect((await pay({}, 'none=1')).status).toBe(401);
    expect([sent.length, store.bookingFor(plan.id)]).toEqual([0, undefined]);
    await pay();
    expect((await pay({}, await signIn('bob@example.com'))).status).toBe(409);
  });

  it('needs a confirmed address', async () => {
    const { pay } = await start({ confirmed: false });
    expect((await pay()).body.error.code).toBe('NOT_CONFIRMED');
  });

  it('voids the payment and sends nothing when a part cannot be booked', async () => {
    const { pay, sent } = await start({ failFlight: true });
    const { body } = await pay() as { body: Booking };
    expect(body.payment!.status).toBe('voided');
    expect([body.status, body.totalFare.amountMinor, body.emails, sent.length]).toEqual(['rolled_back', 0, undefined, 0]);
  });

  it('keeps the payment when an email fails, and sends only the rest later', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { post, pay, sent, signIn } = await start({ mailFails: 1 });
    const { body } = await pay() as { body: Booking };
    expect(body.emails!.map((e) => Boolean(e.sentAt))).toEqual([true, true, false, false, false]);
    expect((await post(`/bookings/${body.id}/checkout-emails`, {}, await signIn('bob@example.com'))).status).toBe(404);
    const after = (await post(`/bookings/${body.id}/checkout-emails`, {})).body as Booking;
    expect([after.emails!.every((e) => e.sentAt), sent.length]).toEqual([true, 5]);
  });
});

describe('test cards', () => {
  const good = { number: '4242 4242 4242 4242', expiry: '12/30', code: '123' };
  const now = new Date(2027, 1, 1);
  it('takes a listed card until the end of its month', () => {
    expect(readCard(good, now)).toEqual({ card: TEST_CARDS[0] });
    expect(readCard({ ...good, expiry: '02/27' }, now)).toHaveProperty('card');
    expect(readCard({ ...good, expiry: '01/27' }, now)).toHaveProperty('problems.expiry');
  });
  it('refuses any other number, and incomplete details', () => {
    expect(readCard({ ...good, number: '4111 1111 1111 1111' }, now)).toHaveProperty('problems.number');
    expect(readCard({ number: '', expiry: '13/30', code: '12' }, now)).toEqual({ problems: { number: expect.any(String), expiry: expect.any(String), code: expect.any(String) } });
  });
});
