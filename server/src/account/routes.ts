/** Signing up, signing in, and what is saved to an account. */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { goesTo } from '../../../shared/trip.ts';
import type { Account, Booking, SavedTrip } from '../../../shared/types.ts';
import { tripEnd, type TripStore } from '../booking/store.ts';
import { Counter, type limiter } from '../limits.ts';
import { CODE_MINUTES, MOST_WATCHES, SESSION_MS, tidyEmail, type Accounts, type CodePurpose, type User } from './accounts.ts';
import type { Mailer } from './mailer.ts';
import type { TripPlanner } from '../planner/tripPlanner.ts';
import { checkOnVisit, lowestFlights } from './watches.ts';
import { hashPassword, passwordMatches } from './passwords.ts';
import { codeEmail, ticketEmail } from './ticketEmail.ts';

const COOKIE = 'session';
const HOUR = 3_600_000;

const email = z.email('Enter a valid email address.').max(254, 'Enter a valid email address.');
const newPassword = z.string().min(10, 'Use at least 10 characters.').max(200, 'Use at most 200 characters.');
const code = z.string().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^\d{8}$/, 'Enter the 8 digits from the email.'));

export type Fail = (res: Response, status: number, code: string, message: string, field?: string) => void;

export interface AccountOptions {
  accounts: Accounts;
  mailer?: Mailer;
  store: TripStore;
  planner: TripPlanner;
  limit: ReturnType<typeof limiter>;
  /** Keeps the server running until this has finished, after the answer has gone out. */
  finishLater(work: Promise<unknown>): void;
  fail: Fail;
}

/** Whoever is signed in on this request. */
export const signedIn = (res: Response): User | undefined => res.locals.user as User | undefined;

function sessionToken(req: Request): string | undefined {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE && value) return value;
  }
  return undefined;
}

/** Finds out who is asking. Comes before every route that saves or opens something. */
export const readSession = (accounts: Accounts, fail: Fail) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  // Browsers say when another website sent the request. Such a page may not act for the person who is signed in.
  const from = req.get('Sec-Fetch-Site');
  if (req.method !== 'GET' && req.method !== 'HEAD' && from && from !== 'same-origin' && from !== 'none') {
    return fail(res, 403, 'OTHER_SITE', 'This request came from another website.');
  }
  const token = sessionToken(req);
  if (token) res.locals.user = await accounts.bySession(token);
  next();
};

const isBooked = (r: Booking['segments'][number]) => r.status === 'marked_booked' || r.status === 'confirmed';

function toSavedTrip(booking: Booking): SavedTrip {
  const { journeys, request } = booking.itinerary;
  const first = journeys[0]!;
  const parts = booking.segments.filter((r) => r.status !== 'not_required');
  return {
    id: booking.id, from: request.origin.label, to: goesTo(request), tripType: request.tripType,
    departAt: first.departAt, timeZone: first.from.timeZone, endsAt: new Date(tripEnd(booking)).toISOString(),
    booked: parts.filter(isBooked).length, parts: parts.length, failed: booking.failure !== undefined, ...(booking.payment ? { test: true } : {}), total: booking.totalFare,
  };
}

export function accountRoutes({ accounts, mailer, store, planner, limit, finishLater, fail }: AccountOptions): Router {
  const router = Router();
  const slow = limit('account');
  /** Guesses at one account's password, wherever they come from. */
  const tries = new Counter(20, HOUR / 4);
  /** Codes sent to one address, so that nobody can fill someone else's inbox. */
  const codes = new Counter(5, HOUR);

  const cookie = (req: Request) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' }) as const;
  const signIn = async (req: Request, res: Response, user: User): Promise<void> => {
    const old = sessionToken(req);
    if (old) await accounts.endSession(old);
    res.cookie(COOKIE, await accounts.startSession(user.id), { ...cookie(req), maxAge: SESSION_MS });
  };
  const shown = ({ email, confirmed }: User): { account: Account } => ({ account: { email, confirmed } });
  const mustSignIn = (_req: Request, res: Response, next: NextFunction): void =>
    (signedIn(res) ? next() : fail(res, 401, 'SIGN_IN', 'Sign in first.'));
  const sendCode = async (user: User, purpose: CodePurpose): Promise<void> =>
    mailer!.send({ to: user.email, ...codeEmail(purpose, await accounts.makeCode(user.id, purpose), CODE_MINUTES) });

  router.get('/', (_req, res) => {
    const user = signedIn(res);
    res.json(user ? shown(user) : { account: null });
  });

  router.post('/sign-up', slow, async (req, res) => {
    const given = z.object({ email, password: newPassword }).parse(req.body);
    if (tidyEmail(given.password) === tidyEmail(given.email)) return fail(res, 400, 'INVALID_REQUEST', 'Choose a password that is not your email address.', 'password');
    const user = await accounts.create(given.email, await hashPassword(given.password));
    if (!user) return fail(res, 409, 'HAS_ACCOUNT', 'This email address already has an account. Sign in instead.', 'email');
    await signIn(req, res, user);
    // The account works without it, and another code can be asked for.
    if (mailer && !codes.take(user.email)) await sendCode(user, 'confirm').catch((error: unknown) => console.error('The first code was not sent.', (error as Error).message));
    res.status(201).json(shown(user));
  });

  router.post('/sign-in', slow, async (req, res) => {
    const given = z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }).parse(req.body);
    if (tries.take(tidyEmail(given.email))) return fail(res, 429, 'TOO_MANY', 'There were too many tries for this account. Wait 15 minutes, then try again.');
    const user = await accounts.byEmail(given.email);
    if (!(await passwordMatches(given.password, user?.passwordHash))) return fail(res, 401, 'WRONG_PASSWORD', 'The email address or password is not right.', 'password');
    await signIn(req, res, user!);
    res.json(shown(user!));
  });

  router.post('/sign-out', async (req, res) => {
    const token = sessionToken(req);
    if (token) await accounts.endSession(token);
    res.clearCookie(COOKIE, cookie(req));
    res.json({ account: null });
  });

  router.post('/confirm/send', slow, mustSignIn, async (_req, res) => {
    const user = signedIn(res)!;
    if (!mailer) return fail(res, 404, 'NOT_FOUND', 'Email is not set up.');
    if (codes.take(user.email)) return fail(res, 429, 'TOO_MANY', 'Several codes were sent already. Wait an hour, then try again.');
    await sendCode(user, 'confirm');
    res.json({ sent: true });
  });

  router.post('/confirm', slow, mustSignIn, async (req, res) => {
    const given = z.object({ code }).parse(req.body);
    const user = signedIn(res)!;
    if (!await accounts.useCode(user.id, 'confirm', given.code)) return fail(res, 400, 'WRONG_CODE', 'That code is not right, or it is too old. Check it, or ask for a new one.', 'code');
    await accounts.confirm(user.id);
    res.json(shown({ ...user, confirmed: true }));
  });

  router.post('/reset/send', slow, async (req, res) => {
    const given = z.object({ email }).parse(req.body);
    if (!mailer) return fail(res, 404, 'NOT_FOUND', 'Email is not set up.');
    if (codes.take(tidyEmail(given.email))) return fail(res, 429, 'TOO_MANY', 'Several codes were sent already. Wait an hour, then try again.');
    const user = await accounts.byEmail(given.email);
    // The answer is the same, and as quick, whether or not there is such an account.
    if (user) finishLater(sendCode(user, 'reset').catch((error: unknown) => console.error('A code was not sent.', (error as Error).message)));
    res.json({ sent: true });
  });

  router.post('/reset', slow, async (req, res) => {
    const given = z.object({ email, code, password: newPassword }).parse(req.body);
    const user = await accounts.byEmail(given.email);
    if (!user || !await accounts.useCode(user.id, 'reset', given.code)) return fail(res, 400, 'WRONG_CODE', 'That code is not right, or it is too old. Check it, or ask for a new one.', 'code');
    await accounts.setPassword(user.id, await hashPassword(given.password));
    // Whoever typed the code can read that inbox.
    await accounts.confirm(user.id);
    await signIn(req, res, user);
    res.json(shown({ ...user, confirmed: true }));
  });

  /** Deletes the account and everything saved to it. The password is asked for again, in case someone else is at the screen. */
  router.post('/delete', slow, mustSignIn, async (req, res) => {
    const given = z.object({ password: z.string().min(1, 'Enter your password.').max(200) }).parse(req.body);
    const user = signedIn(res)!;
    if (tries.take(user.email)) return fail(res, 429, 'TOO_MANY', 'There were too many tries for this account. Wait 15 minutes, then try again.');
    if (!(await passwordMatches(given.password, user.passwordHash))) return fail(res, 401, 'WRONG_PASSWORD', 'The password is not right.', 'password');
    const trips = await accounts.tripIds(user.id);
    const found = await Promise.all(trips.map((id) => store.booking(id)));
    if (found.some((b) => b?.status === 'in_progress')) return fail(res, 409, 'NOT_ALLOWED', 'A trip is being booked right now. Wait until that has finished.');
    // The trips go first. The other way round, a stop in between would leave them without an owner.
    for (const id of trips) await store.deleteBooking(id);
    await accounts.delete(user.id);
    res.clearCookie(COOKIE, cookie(req));
    res.json({ account: null });
  });

  router.get('/trips', mustSignIn, async (_req, res) => {
    const ids = await accounts.tripIds(signedIn(res)!.id);
    const found = (await Promise.all(ids.map(async (id) => {
      const booking = await store.booking(id);
      // Finished trips can be deleted after a while, which the account does not hear about.
      if (!booking) await accounts.removeTrip(id);
      return booking ?? [];
    }))).flat();
    // A trip that was planned again shows once, as the newer plan.
    const replaced = new Set(found.map((b) => b.itinerary.replaces));
    const trips = found.filter((b) => !replaced.has(b.id)).map(toSavedTrip).sort((a, b) => a.departAt.localeCompare(b.departAt));
    res.json({ trips });
  });

  /** Saves a trip that was booked before signing in. */
  router.post('/trips', mustSignIn, async (req, res) => {
    const { bookingId } = z.object({ bookingId: z.string().max(60) }).parse(req.body);
    const user = signedIn(res)!;
    const booking = await store.booking(bookingId);
    const owner = await accounts.ownerOf(bookingId);
    if (!booking || (owner && owner !== user.id)) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    res.json(await keepTrip(accounts, store, user, booking));
  });

  router.get('/searches', mustSignIn, async (_req, res) => void res.json({ searches: await accounts.searches(signedIn(res)!.id) }));
  router.delete('/searches', mustSignIn, async (_req, res) => {
    await accounts.deleteSearches(signedIn(res)!.id);
    res.json({ deleted: true });
  });
  router.delete('/searches/:id', mustSignIn, async (req, res) => {
    await accounts.deleteSearches(signedIn(res)!.id, req.params.id as string);
    res.json({ deleted: true });
  });

  /** Trips whose price is tracked. */
  router.get('/watches', mustSignIn, async (_req, res) => void res.json({ watches: await accounts.watches(signedIn(res)!.id) }));
  router.post('/watches', mustSignIn, async (req, res) => {
    const { itineraryId } = z.object({ itineraryId: z.string().max(60) }).parse(req.body);
    const itinerary = await store.itinerary(itineraryId);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    const price = lowestFlights(itinerary);
    if (!price) return fail(res, 409, 'NO_LIVE_PRICE', 'There is no live flight price to track for this trip.');
    const user = signedIn(res)!;
    if (!await accounts.watch(user.id, itinerary.request, price)) return fail(res, 409, 'TOO_MANY', `You track ${MOST_WATCHES} trips already. Stop one in My trips first.`);
    res.status(201).json({ watches: await accounts.watches(user.id) });
  });
  /** Looks up the prices that were not looked up lately. */
  router.post('/watches/check', limit('price'), mustSignIn, async (_req, res) => {
    const user = signedIn(res)!;
    await checkOnVisit({ accounts, planner, ...(mailer?.kind === 'smtp' ? { mailer } : {}) }, user.id);
    res.json({ watches: await accounts.watches(user.id) });
  });
  router.delete('/watches/:id', mustSignIn, async (req, res) => {
    const user = signedIn(res)!;
    await accounts.unwatch(user.id, req.params.id as string);
    res.json({ watches: await accounts.watches(user.id) });
  });
  return router;
}

/** Puts a trip in an account. From then on nobody else can open it. */
export async function keepTrip(accounts: Accounts, store: TripStore, user: User, booking: Booking): Promise<Booking> {
  await accounts.addTrip(user.id, booking.id);
  booking.inAccount = true;
  await store.saveBooking(booking);
  return booking;
}

/** Emails a trip to the account's own address, and to no other, so that nobody can use this to send mail to strangers. */
export function ticketSender(mailer: Mailer | undefined, fail: Fail) {
  const today = new Counter(20, 24 * HOUR);
  return async (req: Request, res: Response, booking: Booking): Promise<void> => {
    const { locale } = z.object({ locale: z.string().max(40).optional() }).parse(req.body ?? {});
    const user = signedIn(res);
    if (!mailer) return fail(res, 404, 'NOT_FOUND', 'Email is not set up.');
    if (!user) return fail(res, 401, 'SIGN_IN', 'Sign in to have your ticket emailed.');
    if (!user.confirmed) return fail(res, 403, 'NOT_CONFIRMED', 'Confirm your email address first.');
    if (booking.failure || booking.status === 'in_progress') return fail(res, 409, 'NOT_ALLOWED', 'This trip is not ready to send. Sort out the part that is not available first.');
    if (today.take(user.id)) return fail(res, 429, 'TOO_MANY', 'You sent 20 tickets today. Try again tomorrow.');
    await mailer.send({ to: user.email, ...ticketEmail(booking, locale) });
    res.json({ sentTo: user.email });
  };
}
