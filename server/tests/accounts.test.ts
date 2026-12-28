/** Accounts, what is saved to them, and the emailed ticket. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Booking, Itinerary, SavedSearch, SavedTrip } from '../../shared/types.ts';
import { Accounts, CODE_MINUTES, MOST_SEARCHES, SESSION_MS } from '../src/account/accounts.ts';
import { createMailer, MailError, type Mailer, type Message } from '../src/account/mailer.ts';
import { hashPassword, passwordMatches } from '../src/account/passwords.ts';
import { ticketEmail } from '../src/account/ticketEmail.ts';
import { createApp, type AppDependencies } from '../src/app.ts';
import { BookingAgent } from '../src/booking/bookingAgent.ts';
import { openChecklist, reportSegment } from '../src/booking/checklist.ts';
import { Store } from '../src/booking/store.ts';
import { FileDatabase } from '../src/database/fileDatabase.ts';
import { createGeocoder } from '../src/geocoding/geocoders.ts';
import { createProviders } from '../src/providers/registry.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

const servers: { close(): unknown }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  vi.restoreAllMocks();
});

const PASSWORD = 'correct horse battery';
const codeIn = (m: Message | undefined) => /\d{4} \d{4}/.exec(m!.text)![0];

async function start(extra: Partial<AppDependencies> = {}) {
  const sent: Message[] = [];
  const mailer: Mailer = { kind: 'smtp', send: async (m) => void sent.push(m) };
  const providers = createProviders({});
  const store = new Store();
  const accounts = await Accounts.open(new FileDatabase(':memory:'));
  const app = createApp({ geocoder: createGeocoder({ GEOCODER: 'sample' }), planner: makePlanner(providers), agent: new BookingAgent(providers), store, mockProviders: true, liveFlights: null, bookingMode: 'links', accounts, mailer, ...extra });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  /** One browser, with its own cookie. */
  const browser = () => {
    let cookie = '';
    const call = async (method: string, path: string, body?: unknown, headers = {}) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return { status: res.status, body: await res.json(), setCookie: set };
    };
    const signUp = (email: string) => call('POST', '/account/sign-up', { email, password: PASSWORD });
    const book = async (from = call) => {
      const plan = (await from('POST', '/itineraries', trip('newYork', 'london'))).body as Itinerary;
      return (await from('POST', '/bookings', { itineraryId: plan.id })).body as Booking;
    };
    return { call, signUp, book, cookie: () => cookie };
  };
  return { browser, sent, store, accounts };
}

describe('signing in', () => {
  it('signs up, out and in again, whatever the capitals in the address', async () => {
    const { browser } = await start();
    const { call, signUp } = browser();
    const made = await signUp('Ana@Example.com');
    expect([made.status, made.body]).toEqual([201, { account: { email: 'ana@example.com', confirmed: false } }]);
    expect(made.setCookie).toMatch(/HttpOnly; SameSite=Lax/);
    expect((await call('GET', '/account')).body.account.email).toBe('ana@example.com');
    await call('POST', '/account/sign-out', {});
    expect((await call('GET', '/account')).body).toEqual({ account: null });
    expect((await call('POST', '/account/sign-in', { email: 'ANA@example.com', password: PASSWORD })).status).toBe(200);
  });

  it('ends the session on the server too, so an old cookie is no use', async () => {
    const { browser } = await start();
    const { call, signUp, cookie } = browser();
    await signUp('ana@example.com');
    const old = cookie();
    await call('POST', '/account/sign-out', {});
    expect((await browser().call('GET', '/account', undefined, { cookie: old })).body).toEqual({ account: null });
  });

  it('does not say whether the address or the password was wrong', async () => {
    const { browser } = await start();
    await browser().signUp('ana@example.com');
    const wrong = await browser().call('POST', '/account/sign-in', { email: 'ana@example.com', password: 'something else' });
    const nobody = await browser().call('POST', '/account/sign-in', { email: 'bob@example.com', password: 'something else' });
    expect([wrong.status, wrong.setCookie]).toEqual([401, null]);
    expect(nobody).toEqual(wrong);
  });

  it('refuses a short password, a bad address and a second account', async () => {
    const { browser } = await start();
    const { call, signUp } = browser();
    expect((await call('POST', '/account/sign-up', { email: 'ana@example.com', password: 'short' })).body.error.field).toBe('password');
    expect((await call('POST', '/account/sign-up', { email: 'ana', password: PASSWORD })).body.error.field).toBe('email');
    await signUp('ana@example.com');
    expect((await browser().signUp('ANA@example.com')).status).toBe(409);
  });

  it('stops guessing at one account', async () => {
    const { browser } = await start();
    await browser().signUp('ana@example.com');
    const guess = () => browser().call('POST', '/account/sign-in', { email: 'ana@example.com', password: 'wrong' });
    const codes = (await Promise.all(Array.from({ length: 21 }, guess))).map((r) => r.status);
    expect(codes.filter((c) => c === 429)).toHaveLength(1);
  });

  it('refuses a change that another website sends', async () => {
    const { browser } = await start();
    const { call, signUp } = browser();
    await signUp('ana@example.com');
    expect((await call('POST', '/account/sign-out', {}, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await call('GET', '/account')).body.account).not.toBeNull();
  });

  it('keeps no password and no token that could be used', async () => {
    const hash = await hashPassword(PASSWORD);
    expect(hash).not.toContain(PASSWORD);
    expect([await passwordMatches(PASSWORD, hash), await passwordMatches('other', hash), await passwordMatches(PASSWORD, undefined)]).toEqual([true, false, false]);
    expect(await hashPassword(PASSWORD)).not.toBe(hash);
  });

  it('ends a session after 30 days', async () => {
    let now = 0;
    const accounts = await Accounts.open(new FileDatabase(':memory:'), () => now);
    const token = await accounts.startSession((await accounts.create('ana@example.com', 'x'))!.id);
    now = SESSION_MS - 1;
    expect((await accounts.bySession(token))?.email).toBe('ana@example.com');
    now = SESSION_MS;
    expect(await accounts.bySession(token)).toBeUndefined();
  });
});

describe('codes by email', () => {
  it('confirms the address once', async () => {
    const { browser, sent } = await start();
    const { call, signUp } = browser();
    await signUp('ana@example.com');
    expect(sent.map((m) => m.to)).toEqual(['ana@example.com']);
    const code = codeIn(sent[0]);
    expect((await call('POST', '/account/confirm', { code })).body.account.confirmed).toBe(true);
    expect((await call('POST', '/account/confirm', { code })).status).toBe(400);
  });

  it('chooses a new password and signs out everyone else', async () => {
    const { browser, sent } = await start();
    const old = browser();
    await old.signUp('ana@example.com');
    const { call } = browser();
    await call('POST', '/account/reset/send', { email: 'ana@example.com' });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const reset = await call('POST', '/account/reset', { email: 'ana@example.com', code: codeIn(sent[1]), password: 'a brand new one' });
    expect(reset.body.account).toEqual({ email: 'ana@example.com', confirmed: true });
    expect((await old.call('GET', '/account')).body.account).toBeNull();
    expect((await browser().call('POST', '/account/sign-in', { email: 'ana@example.com', password: PASSWORD })).status).toBe(401);
    expect((await browser().call('POST', '/account/sign-in', { email: 'ana@example.com', password: 'a brand new one' })).status).toBe(200);
  });

  it('answers the same for an address without an account, and sends nothing', async () => {
    const { browser, sent } = await start();
    expect((await browser().call('POST', '/account/reset/send', { email: 'bob@example.com' })).body).toEqual({ sent: true });
    expect(sent).toHaveLength(0);
  });

  it('stops working after five wrong tries, after a while, and for another purpose', async () => {
    let now = 0;
    const accounts = await Accounts.open(new FileDatabase(':memory:'), () => now);
    const { id } = (await accounts.create('ana@example.com', 'x'))!;
    const wrong = (code: string) => (code === '00000000' ? '11111111' : '00000000');
    let code = await accounts.makeCode(id, 'reset');
    expect(await accounts.useCode(id, 'confirm', code)).toBe(false);
    for (let i = 0; i < 5; i++) expect(await accounts.useCode(id, 'reset', wrong(code))).toBe(false);
    expect(await accounts.useCode(id, 'reset', code)).toBe(false);
    code = await accounts.makeCode(id, 'reset');
    now = CODE_MINUTES * 60_000;
    expect(await accounts.useCode(id, 'reset', code)).toBe(false);
  });

  it('sends at most five an hour to one address', async () => {
    const { browser } = await start();
    const { call } = browser();
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await call('POST', '/account/reset/send', { email: 'bob@example.com' })).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe('what an account keeps', () => {
  it('lists its own trips and opens them for nobody else', async () => {
    const { browser } = await start();
    const [ana, bob, guest] = [browser(), browser(), browser()];
    await ana.signUp('ana@example.com');
    await bob.signUp('bob@example.com');
    const booking = await ana.book();
    const trips = (await ana.call('GET', '/account/trips')).body.trips as SavedTrip[];
    expect(trips).toMatchObject([{ id: booking.id, from: 'Empire State Building', to: '10 Downing Street', booked: 0, failed: false }]);
    expect((await bob.call('GET', '/account/trips')).body.trips).toEqual([]);

    const step = booking.segments[0]!.segmentId;
    for (const [who, status] of [[bob, 404], [guest, 401]] as const) {
      const tries = [
        ['GET', ''], ['DELETE', ''], ['POST', `/segments/${step}`, { outcome: 'booked' }], ['POST', `/segments/${step}/price`, {}], ['POST', '/delays', {}],
        ['POST', '/status', {}], ['POST', '/replan', {}], ['POST', '/email', {}],
      ] as const;
      for (const [method, path, body] of tries) expect([method, path, (await who.call(method, `/bookings/${booking.id}${path}`, body)).status]).toEqual([method, path, status]);
      expect((await who.call('POST', '/bookings', { itineraryId: booking.itineraryId })).status).toBe(status);
    }
    expect((await bob.call('POST', '/account/trips', { bookingId: booking.id })).status).toBe(404);
    expect((await ana.call('GET', `/bookings/${booking.id}`)).status).toBe(200);
  });

  it('takes in a trip that was booked before signing in', async () => {
    const { browser } = await start();
    const [ana, guest] = [browser(), browser()];
    const booking = await ana.book();
    expect((await guest.call('GET', `/bookings/${booking.id}`)).status).toBe(200);
    expect((await ana.call('POST', '/account/trips', { bookingId: booking.id })).status).toBe(401);
    await ana.signUp('ana@example.com');
    expect((await ana.call('POST', '/account/trips', { bookingId: booking.id })).body.inAccount).toBe(true);
    expect((await guest.call('GET', `/bookings/${booking.id}`)).status).toBe(401);
  });

  it('shows a trip that was planned again once', async () => {
    const { browser } = await start();
    const { call, signUp, book } = browser();
    await signUp('ana@example.com');
    const booking = await book();
    await call('POST', `/bookings/${booking.id}/segments/${booking.segments[0]!.segmentId}`, { outcome: 'unavailable' });
    expect((await call('GET', '/account/trips')).body.trips).toMatchObject([{ failed: true }]);
    const again = (await call('POST', `/bookings/${booking.id}/replan`, {})).body as Itinerary;
    const next = (await call('POST', '/bookings', { itineraryId: again.id })).body as Booking;
    expect(((await call('GET', '/account/trips')).body.trips as SavedTrip[]).map((t) => t.id)).toEqual([next.id]);
  });

  it('keeps searches made while signed in, each once, and removes them', async () => {
    const { browser } = await start();
    const { call, signUp } = browser();
    const list = async () => (await call('GET', '/account/searches')).body.searches as SavedSearch[];
    await call('POST', '/itineraries', trip('newYork', 'paris'));
    await signUp('ana@example.com');
    for (const to of ['london', 'washington', 'london'] as const) await call('POST', '/itineraries', trip('newYork', to));
    const found = await list();
    expect(found.map((s) => s.request.destination.label)).toEqual(['10 Downing Street', 'White House']);
    expect(found[0]!.total.amountMinor).toBeGreaterThan(0);
    await call('DELETE', `/account/searches/${found[0]!.id}`);
    expect(await list()).toHaveLength(1);
    await call('DELETE', '/account/searches');
    expect(await list()).toEqual([]);
  });

  it('drops the oldest searches, and those for days long over', async () => {
    let now = Date.parse('2027-01-01');
    const accounts = await Accounts.open(new FileDatabase(':memory:'), () => now++);
    const { id } = (await accounts.create('ana@example.com', 'x'))!;
    for (let i = 0; i <= MOST_SEARCHES; i++) await accounts.saveSearch(id, trip('newYork', 'london', { currency: `C${i}`, departDate: i < 50 ? '2027-01-10' : '2027-03-10' }), { amountMinor: i, currency: 'USD' });
    expect([(await accounts.searches(id)).length, (await accounts.searches(id)).at(-1)!.total.amountMinor]).toEqual([MOST_SEARCHES, 1]);
    await accounts.tidy(Date.parse('2027-02-01'));
    expect(await accounts.searches(id)).toHaveLength(51);
  });

  it('is deleted with everything in it, after asking for the password', async () => {
    const { browser, store } = await start();
    const { call, signUp, book } = browser();
    await signUp('ana@example.com');
    const booking = await book();
    expect((await call('POST', '/account/delete', { password: 'wrong' })).status).toBe(401);
    expect(store.booking(booking.id)).toBeDefined();
    expect((await call('POST', '/account/delete', { password: PASSWORD })).status).toBe(200);
    expect(store.booking(booking.id)).toBeUndefined();
    expect((await call('POST', '/account/sign-in', { email: 'ana@example.com', password: PASSWORD })).status).toBe(401);
  });

  it('stays shut when accounts are switched off later', async () => {
    const { browser, store } = await start({ accounts: undefined });
    const { call, book } = browser();
    const booking = await book();
    expect((await call('GET', '/config')).body).toMatchObject({ accounts: false, email: null });
    store.saveBooking({ ...booking, inAccount: true });
    expect((await call('GET', `/bookings/${booking.id}`)).status).toBe(401);
  });
});

describe('the emailed ticket', () => {
  const booked = async () => {
    const booking = openChecklist(await planTrip(trip('newYork', 'london', { tripType: 'round-trip', returnDate: inDays(47) })));
    booking.segments.filter((r) => r.status === 'to_book').forEach((r, i) => reportSegment(booking, r.segmentId, { outcome: 'booked', reference: `REF${i}`, paid: { amountMinor: 1000, currency: 'USD' } }));
    return booking;
  };

  it('goes to the confirmed address of the account only', async () => {
    const { browser, sent } = await start();
    const { call, signUp, book } = browser();
    const guest = await browser().book();
    expect((await call('POST', `/bookings/${guest.id}/email`, {})).status).toBe(401);
    await signUp('ana@example.com');
    const booking = await book();
    expect((await call('POST', `/bookings/${booking.id}/email`, {})).body.error.code).toBe('NOT_CONFIRMED');
    await call('POST', '/account/confirm', { code: codeIn(sent[0]) });
    const answer = await call('POST', `/bookings/${booking.id}/email`, { locale: 'en-US', to: 'someone@example.com' });
    expect(answer.body).toEqual({ sentTo: 'ana@example.com' });
    expect([sent.length, sent[1]!.to]).toEqual([2, 'ana@example.com']);
    expect(sent[1]!.text).toContain('not booked yet');
  });

  it('says so when the mail server fails', async () => {
    const { browser, sent, accounts } = await start({ mailer: { kind: 'smtp', send: async (m) => { if (m.html) throw new MailError('The email could not be sent.'); sent.push(m); } } });
    const { call, signUp, book } = browser();
    await signUp('ana@example.com');
    await accounts.confirm((await accounts.byEmail('ana@example.com'))!.id);
    const answer = await call('POST', `/bookings/${(await book()).id}/email`, {});
    expect([answer.status, answer.body.error.code]).toEqual([502, 'EMAIL_FAILED']);
  });

  it('holds every part of both journeys, with its reference and what was paid', async () => {
    const booking = await booked();
    const { text, html, subject, attachments } = ticketEmail(booking, 'en-US');
    const parts = booking.segments.filter((r) => r.status === 'marked_booked');
    expect(parts.length).toBeGreaterThan(3);
    for (const { confirmationId } of parts) for (const body of [text, html, attachments![0]!.content]) expect(body).toContain(confirmationId);
    const flights = booking.itinerary.journeys.flatMap((j) => j.segments.flatMap((s) => (s.flights ?? []).map((f) => f.number ?? f.airline)));
    for (const number of flights) expect(text).toContain(number);
    expect(text).toContain(`Total: $${parts.length * 10}.00`);
    expect(text).toMatch(/GOING, [\s\S]*COMING BACK, /);
    expect(text).not.toContain('not booked yet');
    expect(subject).toContain('Your trip to 10 Downing Street');
  });

  it('shows typed text as text, never as part of the page', async () => {
    const booking = await booked();
    booking.segments.find((r) => r.confirmationId)!.confirmationId = '<img src=x onerror=alert(1)>';
    booking.itinerary.journeys[0]!.to.label = '<b>Home</b> & away';
    const { html } = ticketEmail(booking);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>Home</b>');
    expect(html).toContain('&#60;b&#62;Home&#60;/b&#62; &#38; away');
  });
});

describe('sending', () => {
  it('saves emails as files when no mail server is set up', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const folder = mkdtempSync(join(tmpdir(), 'outbox-'));
    await createMailer({}, folder)!.send({ to: 'ana@example.com', subject: 'Hello/../there', text: 'Hi' });
    const [name] = readdirSync(folder);
    expect(name).toMatch(/Hello there\.eml$/);
    expect(readFileSync(join(folder, name!), 'utf8')).toContain('To: ana@example.com');
    rmSync(folder, { recursive: true });
    expect(createMailer({})).toBeUndefined();
  });

  it('sends the ticket through a real mail connection, up to the daily limit', async () => {
    let received = '';
    const server = createServer((socket) => {
      let data = false;
      socket.write('220 test\r\n');
      socket.on('data', (chunk) => {
        const text = chunk.toString();
        if (data) {
          received += text;
          if (received.endsWith('\r\n.\r\n')) { data = false; socket.write('250 ok\r\n'); }
        } else if (text.startsWith('DATA')) { data = true; socket.write('354 go\r\n'); } else if (text.startsWith('QUIT')) socket.end('221 bye\r\n');
        else { received += text; socket.write('250 ok\r\n'); }
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    servers.push(server);
    const mailer = createMailer({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String((server.address() as AddressInfo).port), EMAIL_FROM: 'trips@example.com', EMAIL_DAILY_LIMIT: '1' })!;
    const ticket = { to: 'ana@example.com', ...ticketEmail(openChecklist(await planTrip(trip('newYork', 'london')))) };
    await mailer.send(ticket);
    expect(received).toContain('RCPT TO:<ana@example.com>');
    expect(received).toContain('From: Door to Door <trips@example.com>');
    expect(received).toMatch(/text\/html[\s\S]*trip\.ics/);
    await expect(mailer.send(ticket)).rejects.toThrow('No more emails');
  });

  it('refuses settings that cannot work', () => {
    expect(() => createMailer({ SMTP_HOST: 'smtp.example.com' })).toThrow('EMAIL_FROM');
    expect(() => createMailer({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'a@example.com', SMTP_PORT: 'x' })).toThrow('SMTP_PORT');
  });
});
