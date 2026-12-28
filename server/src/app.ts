import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { recheckedOn, usesFoundPrice, wholeTrip } from '../../shared/cost.ts';
import { TEST_CARD_IDS, TEST_CARDS } from '../../shared/testCards.ts';
import { partyOf, partyProblem } from '../../shared/party.ts';
import { ANY_TIME, MAX_LEGS } from '../../shared/trip.ts';
import type { AppConfig, Booking, DayCheck, Direction, Itinerary, TripRequest } from '../../shared/types.ts';
import { BookingAgent, keyFor, segmentsOf, servicesToAvoid } from './booking/bookingAgent.ts';
import type { Accounts } from './account/accounts.ts';
import { MailError, type Mailer } from './account/mailer.ts';
import { emailsFor, sendEmails } from './account/checkoutEmails.ts';
import { accountRoutes, keepTrip, readSession, signedIn, ticketSender } from './account/routes.ts';
import { checkDaily } from './account/watches.ts';
import type { Assistant } from './assistant/assistant.ts';
import { TripActions } from './assistant/tripActions.ts';
import { payAndBook } from './booking/checkout.ts';
import { bookingLinks } from './booking/bookingLinks.ts';
import { heldBookings, openChecklist, reportSegment } from './booking/checklist.ts';
import { setCardFee, setEnteredFee } from './booking/fees.ts';
import { flightToCheck, recordPriceCheck } from './booking/priceCheck.ts';
import { enterDelay, StatusChecker } from './booking/running.ts';
import { airlineSite, checkAirlinePrices, chooseSeller, enteredPrice, flightsIn, setAirlinePrice } from './booking/sellers.ts';
import type { TripStore } from './booking/store.ts';
import { Counter, limiter } from './limits.ts';
import { DISPLAY_CURRENCIES } from './data/countries.ts';
import { airportByCode, timeZoneAt } from './data/world.ts';
import { GeocoderError, type AddressSearch } from './geocoding/types.ts';
import { PlanError } from './planner/errors.ts';
import { chooseFlight, repeatFlights, repeatSwitches, switchSegment } from './planner/journeys.ts';
import type { TripPlanner } from './planner/tripPlanner.ts';
import type { AirlinePriceSource } from './providers/live/airlinePrices.ts';
import type { FlightStatusSource } from './providers/live/flightStatus.ts';
import type { FailureSwitch } from './providers/mock/support.ts';
import { money } from './util/money.ts';

export interface AppDependencies {
  geocoder: AddressSearch;
  planner: TripPlanner;
  agent: BookingAgent;
  store: TripStore;
  mockProviders: boolean;
  liveFlights: string | null;
  /** Looks up what the airline itself charges. */
  airlinePrices?: AirlinePriceSource;
  /** Says how flights are running on the day. */
  flightStatus?: FlightStatusSource;
  /** links sends the traveller to each provider's own site. simulate lets the booking agent book with the providers. */
  bookingMode: AppConfig['bookingMode'];
  uberClientId?: string;
  /** Answers typed questions about a trip. Without it the helper has its ready answers only. */
  assistant?: Assistant;
  /** Lets travellers sign in and keep their trips and searches. */
  accounts?: Accounts;
  /** Sends tickets and codes. */
  mailer?: Mailer;
  /** Counts requests for each visitor. Off for tests. */
  limitRequests?: boolean;
  /** How many proxies stand in front of the server, so that a visitor's own address can be read. */
  trustProxy?: number;
  /** Days that a finished trip is kept. Undefined keeps it until someone deletes it. */
  retentionDays?: number;
  /** For hosts that stop the server between requests: keeps it running until this has finished. */
  finishLater?: (work: Promise<unknown>) => void;
  /** Lets a scheduler start the daily check of tracked prices. Without it that address does not exist. */
  cronSecret?: string;
  /** Present only when the demo may make a booking fail on purpose. */
  failures?: FailureSwitch;
}

const point = z.object({
  label: z.string().trim().min(1).max(200),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  countryCode: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  city: z.boolean().optional(),
});

const bagCount = z.object({ cabin: z.number().int().min(0).max(1), checked: z.number().int().min(0).max(2) });
const direction = z.custom<Direction>((value) => typeof value === 'string' && /^(outbound|return|leg-[2-9])$/.test(value), 'There is no such part of the trip.');

const tripRequest = z.object({
  origin: point,
  destination: point,
  tripType: z.enum(['one-way', 'round-trip', 'multi-city']),
  departDate: z.string(),
  returnDate: z.string().optional(),
  more: z.array(z.object({ origin: point, destination: point, departDate: z.string() })).max(MAX_LEGS - 1, `Plan at most ${MAX_LEGS} trips at once.`).optional(),
  cabin: z.enum(['economy', 'premium', 'business', 'first']).optional(),
  earliestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default(ANY_TIME),
  arriveBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  hourValueUsd: z.number().min(0).max(1000).optional(),
  travellers: z.object({ adults: z.number().int().min(1, 'At least one adult has to travel.').max(9), children: z.number().int().min(0).max(8), infants: z.number().int().min(0).max(9) })
    .superRefine((party, ctx) => {
      const problem = partyProblem(party);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }).optional(),
  bags: bagCount.optional(),
  cardFeePercent: z.number().min(0).max(10).optional(),
  currency: z.enum(DISPLAY_CURRENCIES as [string, ...string[]]).default('USD'),
})
  // Only the kind of trip that has them keeps its other days.
  .transform(({ returnDate, more, ...request }): TripRequest => ({
    ...request, ...(request.tripType === 'round-trip' && returnDate !== undefined ? { returnDate } : {}), ...(request.tripType === 'multi-city' && more ? { more } : {}),
  }));

/** Vercel stops a request after 60 seconds, and the last check can take 20. */
const CRON_WORK_MS = 35_000;

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time.');
const realDate = z.iso.date('Enter a date.');
const reachRequest = z.object({
  origin: point, budget: z.number().positive('Enter a budget above zero.').max(10_000_000), currency: z.enum(DISPLAY_CURRENCIES as [string, ...string[]]).default('USD'),
  departDate: realDate, departTime: clockTime, arriveDate: realDate, arriveTime: clockTime,
});

const travelerDetails = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(100), email: z.email('Enter a valid email address.') });

const bookingRequest = z.object({
  itineraryId: z.string(),
  traveler: travelerDetails,
  simulateFailureSegmentId: z.string().optional(),
});

/** The card is one of the app's own test cards, by name. A field with a card number in it is refused, not ignored. */
const checkoutRequest = z.strictObject({
  name: travelerDetails.shape.name,
  card: z.enum(TEST_CARD_IDS, 'Only the test cards work here.'),
  /** What the page showed, so that nobody agrees to one amount and gets another. */
  total: z.object({ amountMinor: z.number().int(), currency: z.string() }),
  locale: z.string().max(40).optional(),
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const assistantMessage = z.object({
  message: z.string().trim().min(1, 'Type a question.').max(1000, 'Keep the question under 1,000 characters.'),
  conversationId: z.string().max(60).optional(),
  itineraryId: z.string().max(60).optional(), bookingId: z.string().max(60).optional(),
});

const flightChange = z.union([
  z.object({ site: z.string().max(60) }),
  z.object({ price: z.object({ amount: z.number().positive('Enter a price above zero.').max(10_000_000), currency: z.enum(DISPLAY_CURRENCIES as [string, ...string[]]) }).nullable() }),
]);

const costChange = z.union([
  z.object({ cardFeePercent: z.number().min(0).max(10, 'Enter a card fee of 10% or less.') }),
  z.object({ offerId: z.string(), fee: z.number().min(0).max(10_000_000).nullable() }),
]);

const delayReport = z.object({
  segmentId: z.string(), leg: z.number().int().min(0).default(0),
  minutes: z.number().int().min(-120).max(2880).nullable(), cancelled: z.boolean().optional(),
});

const segmentReport = z.object({
  outcome: z.enum(['booked', 'unavailable', 'cancelled', 'undo']),
  reference: z.string().trim().max(60).optional(),
  paid: z.object({ amount: z.number().min(0).max(10_000_000), currency: z.enum(DISPLAY_CURRENCIES as [string, ...string[]]) }).optional(),
});

const fail = (res: Response, status: number, code: string, message: string, field?: string) =>
  void res.status(status).json({ error: { code, message, field } });

export function createApp({ geocoder, planner, agent, store, mockProviders, liveFlights, airlinePrices, flightStatus, bookingMode, uberClientId, failures, assistant, limitRequests = false, trustProxy, retentionDays, accounts, mailer, finishLater = () => {}, cronSecret }: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy);
  const limit = limiter(limitRequests);
  app.use((_req, res, next) => {
    // Nobody else's page may frame this one, and other sites are not told where a visitor came from.
    res.set({ 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    next();
  });
  // Trips and bookings are personal, so no browser or proxy may keep a copy.
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  /** For whatever watches the server. It is not counted. */
  app.get('/api/health', (_req, res) => void res.json({ ok: true }));
  app.use('/api', limit('any'));
  app.use(express.json({ limit: '50kb' }));

  if (accounts) {
    app.use('/api', readSession(accounts, fail));
    app.use('/api/account', accountRoutes({ accounts, mailer, store, planner, limit, finishLater, fail }));
  }
  if (accounts && cronSecret) {
    const secret = createHash('sha256').update(`Bearer ${cronSecret}`).digest();
    app.get('/api/cron/prices', async (req, res) => {
      if (!timingSafeEqual(createHash('sha256').update(req.get('Authorization') ?? '').digest(), secret)) return fail(res, 401, 'NOT_ALLOWED', 'This address is for the scheduler.');
      res.json({ checked: await checkDaily({ accounts, planner, ...(mailer?.kind === 'smtp' ? { mailer } : {}) }, CRON_WORK_MS) });
    });
  }
  /** True when someone else's account holds this trip, or nobody is signed in to the one that does. It has then answered. */
  const isPrivate = async (booking: Booking | undefined, res: Response): Promise<boolean> => {
    // Without accounts nobody can show that a saved trip is theirs, so it stays shut.
    const owner = booking && (accounts ? await accounts.ownerOf(booking.id) : booking.inAccount && 'someone');
    const user = signedIn(res);
    if (!owner || owner === user?.id) return false;
    if (user) fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    else fail(res, 401, 'SIGN_IN', 'This trip is saved to an account. Sign in to open it.');
    return true;
  };
  app.use('/api/bookings/:id', async (req, res, next) => {
    if (!(await isPrivate(await store.booking(req.params.id as string), res))) next();
  });

  const checkout = bookingMode === 'links' && accounts !== undefined && mailer !== undefined;
  /** Each checkout sends several emails, so there are few in a day for one account. */
  const checkouts = new Counter(10, 86_400_000);

  const statusChecker = flightStatus && new StatusChecker(flightStatus);

  const forWeb = (plain: Itinerary): Itinerary => {
    return { ...plain, ...(planner.canCompareWeek(plain) ? { weekPrices: true } : {}), ...(planner.canStopOver(plain) ? { stopovers: true } : {}) };
  };

  /** The itinerary, if it can still be changed. Otherwise says why not. */
  const changeable = async (id: string, res: Response): Promise<Itinerary | undefined> => {
    if (await store.bookingFor(id)) return void fail(res, 409, 'ALREADY_BOOKED', 'This trip is already being booked, so it cannot be changed.');
    const itinerary = await store.itinerary(id);
    if (!itinerary) return void fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    return itinerary;
  };

  const [planLimit, priceLimit] = [limit('plan'), limit('price')];

  app.get('/api/config', (_req, res) => {
    const config: AppConfig = {
      currencies: DISPLAY_CURRENCIES,
      geocoder: { name: geocoder.name, attribution: geocoder.attribution },
      mockProviders,
      liveFlights,
      airlinePrices: airlinePrices !== undefined && bookingMode === 'links',
      bookingMode,
      checkout,
      flightStatus: flightStatus?.name ?? null,
      assistant: assistant !== undefined,
      retentionDays: retentionDays ?? null,
      accounts: accounts !== undefined,
      email: (accounts && mailer?.kind) ?? null,
      dailyPrices: accounts !== undefined && Boolean(cronSecret),
      failureSimulation: bookingMode === 'simulate' && failures !== undefined,
    };
    res.json(config);
  });

  app.get('/api/geocode', limit('address'), async (req, res) => {
    const text = z.string().trim().min(2).max(200).safeParse(req.query.q);
    if (!text.success) return fail(res, 400, 'INVALID_REQUEST', 'Type at least 2 characters.');
    // `suggest` marks a request made while typing, which some address servers do not allow.
    res.json({ results: await (req.query.suggest ? geocoder.suggest(text.data) : geocoder.search(text.data)) });
  });

  /** Where airports are and what clock they keep, for the map and the flight guides. Codes that are not known are left out. */
  app.get('/api/airports', (req, res) => {
    const codes = z.string().regex(/^[A-Z]{3}(,[A-Z]{3}){0,19}$/).safeParse(req.query.codes);
    if (!codes.success) return fail(res, 400, 'INVALID_REQUEST', 'Give up to 20 airport codes.');
    const found = codes.data.split(',').flatMap((code) => airportByCode(code) ?? []);
    res.json(Object.fromEntries(found.map((a) => [a.code, { lat: a.lat, lon: a.lon, countryCode: a.countryCode, timeZone: timeZoneAt(a) }])));
  });

  app.post('/api/itineraries', planLimit, async (req, res) => {
    const itinerary = await planner.plan(tripRequest.parse(req.body), [], { effort: 'first' });
    await store.saveItinerary(itinerary);
    const user = signedIn(res);
    if (user) await accounts?.saveSearch(user.id, itinerary.request, itinerary.totalFare);
    res.status(201).json(forWeb(itinerary));
  });

  /** The same trip on another day, as figures only. Nothing is saved, so choosing that day plans it afresh. */
  app.post('/api/day-checks', limit('day'), async (req, res) => {
    const request = tripRequest.parse(req.body);
    const { journeys } = await planner.plan(request, [], { backups: false, effort: 'few' });
    const check: DayCheck = {
      departDate: request.departDate, ...(request.returnDate ? { returnDate: request.returnDate } : {}),
      journeys: journeys.map((j) => (j.flightOptions ?? [{ segments: j.segments }]).map(({ segments }) => {
        const { minutes, money: cost } = wholeTrip(segments);
        return { minutes, cost, live: segments.every((s) => s.mode !== 'flight' || s.quote.kind === 'live') };
      })),
    };
    res.json(check);
  });

  /**
   * The flights that the first answer did not wait for. The plan on screen changes
   * with them only while the traveller has not settled on anything, and after that
   * just the list grows.
   */
  app.post('/api/itineraries/:id/more', priceLimit, async (req, res) => {
    const { settled } = z.object({ settled: z.boolean() }).parse(req.body);
    const id = req.params.id as string;
    const before = await changeable(id, res);
    if (!before) return;
    if (!before.moreToCome) return void res.json(forWeb(before));
    const all = await planner.withAllFlights(before).catch((error: unknown) => {
      if (!(error instanceof PlanError)) throw error;
      return before;
    });
    // The traveller may have picked or changed something meanwhile.
    const current = await changeable(id, res);
    if (!current) return;
    const untouched = !settled && JSON.stringify(current) === JSON.stringify(before);
    const { moreToCome: _done, ...result } = untouched ? all : {
      ...current, journeys: current.journeys.map((j) => {
        const flightList = all.journeys.find((other) => other.direction === j.direction)?.flightList;
        return flightList ? { ...j, flightList } : j;
      }),
    };
    await store.saveItinerary(result);
    res.json(forWeb(result));
  });

  /** What the flights cost on seven days. `start` is the first of them. */
  app.post('/api/itineraries/:id/week', priceLimit, async (req, res) => {
    const { start } = z.object({ start: isoDate.optional() }).parse(req.body);
    const itinerary = await store.itinerary(req.params.id as string);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    const week = await planner.week(itinerary, start);
    if (!week) return fail(res, 404, 'NOT_FOUND', 'The days of this trip cannot be compared this way.');
    res.json(week);
  });

  /** Cities on the way where the traveller could stay a few nights. */
  app.post('/api/itineraries/:id/stopovers', priceLimit, async (req, res) => {
    const itinerary = await store.itinerary(req.params.id as string);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    const found = await planner.stopovers(itinerary);
    if (!found) return fail(res, 404, 'NOT_FOUND', 'No stay on the way can be priced for this trip.');
    res.json(found);
  });

  /** Someone who starts elsewhere and meets the traveller on arrival. Nothing is saved. */
  app.post('/api/itineraries/:id/joiners', planLimit, async (req, res) => {
    const { origin } = z.object({ origin: point }).parse(req.body);
    const itinerary = await store.itinerary(req.params.id as string);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    res.json(await planner.joiner(itinerary, origin));
  });

  /** The first journey made another way, to race against the plan. Nothing is saved. */
  app.post('/api/itineraries/:id/rivals', planLimit, async (req, res) => {
    const itinerary = await store.itinerary(req.params.id as string);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    res.json({ rivals: await planner.rivals(itinerary) });
  });

  /** Where a budget and a time can take someone. It uses the app's own data and asks no other source for fares. */
  app.post('/api/reach', limit('reach'), async (req, res) => {
    const { origin, budget, currency, ...times } = reachRequest.parse(req.body);
    res.json(await planner.reach(origin, { ...times, budget: money(budget, currency) }));
  });

  /** Changes the card fee for the whole trip, or what the traveller adds for seats and bags on one flight. */
  app.post('/api/itineraries/:id/costs', async (req, res) => {
    const wanted = costChange.parse(req.body);
    const itinerary = await changeable(req.params.id, res);
    if (!itinerary) return;
    if ('offerId' in wanted && !flightsIn(itinerary).some((s) => s.offerId === wanted.offerId)) {
      return fail(res, 404, 'NOT_FOUND', 'That flight is not part of this trip.');
    }
    const changed = 'offerId' in wanted ? setEnteredFee(itinerary, wanted.offerId, wanted.fee) : setCardFee(itinerary, wanted.cardFeePercent);
    await store.saveItinerary(changed);
    res.json(forWeb(changed));
  });

  app.post('/api/itineraries/:id/switch', async (req, res) => {
    const wanted = z.union([z.object({ segmentId: z.string() }), z.object({ flightOptionId: z.string() })]).parse(req.body);
    const itinerary = await changeable(req.params.id, res);
    if (!itinerary) return;
    const switched = 'segmentId' in wanted ? switchSegment(itinerary, wanted.segmentId) : chooseFlight(itinerary, wanted.flightOptionId);
    if (!switched) return fail(res, 404, 'NOT_FOUND', 'There is no other option for that part of the trip.');
    await store.saveItinerary(switched);
    res.json(forWeb(switched));
  });

  /** One of the flights in the list, with its price for more bags. */
  app.post('/api/itineraries/:id/flight-details', priceLimit, async (req, res) => {
    const wanted = z.object({ direction, offerId: z.string().max(300) }).parse(req.body);
    const itinerary = await store.itinerary(req.params.id as string);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');
    const details = await planner.flightDetails(itinerary, wanted.direction, wanted.offerId);
    if (!details) return fail(res, 404, 'NOT_FOUND', 'That flight is not in the list any more.');
    res.json(details);
  });

  /** Picks any flight in the list, and plans the rides around it. */
  app.post('/api/itineraries/:id/pick', async (req, res) => {
    const wanted = z.object({ direction, offerId: z.string().max(300), bags: bagCount.optional() }).parse(req.body);
    const itinerary = await changeable(req.params.id, res);
    if (!itinerary) return;
    const picked = await planner.pickFlight(itinerary, wanted.direction, wanted.offerId, wanted.bags);
    if (!picked) return fail(res, 404, 'NOT_FOUND', 'That flight is not in the list any more.');
    await store.saveItinerary(picked);
    res.json(forWeb(picked));
  });

  /** Books a flight on another site, or records the price the traveller saw on the airline's site. */
  app.post('/api/itineraries/:id/flights/:offerId', async (req, res) => {
    const wanted = flightChange.parse(req.body);
    const itinerary = await changeable(req.params.id, res);
    if (!itinerary) return;
    const { offerId } = req.params;
    const flight = flightsIn(itinerary).find((s) => s.offerId === offerId);
    let changed: Itinerary | undefined;
    if (flight && 'site' in wanted) {
      if (bookingLinks(flight).some((l) => l.site === wanted.site)) changed = chooseSeller(itinerary, offerId, wanted.site);
    } else if (flight && 'price' in wanted) {
      const site = airlineSite(flight);
      if (site) changed = setAirlinePrice(itinerary, offerId, wanted.price && enteredPrice(site, money(wanted.price.amount, wanted.price.currency)));
    }
    if (!changed) return fail(res, 404, 'NOT_FOUND', 'That site does not sell this flight.');
    await store.saveItinerary(changed);
    res.json(forWeb(changed));
  });

  app.post('/api/itineraries/:id/airline-prices', priceLimit, async (req, res) => {
    const id = req.params.id as string;
    const itinerary = await changeable(id, res);
    if (!itinerary) return;
    if (!airlinePrices) return fail(res, 404, 'NOT_FOUND', 'Airline prices are not set up.');
    const changes = await checkAirlinePrices(itinerary, airlinePrices);
    // The traveller may have chosen another flight in the meantime.
    const current = await changeable(id, res);
    if (!current) return;
    const checked = changes.reduce((result, change) => change(result), current);
    await store.saveItinerary(checked);
    res.json(forWeb(checked));
  });

  app.post('/api/bookings', async (req, res) => {
    const { itineraryId } = z.object({ itineraryId: z.string() }).parse(req.body);
    const details = bookingMode === 'simulate' ? bookingRequest.parse(req.body) : undefined;
    // Sending the same itinerary twice returns the first booking, never a second one.
    const existing = await store.bookingFor(itineraryId);
    if (await isPrivate(existing, res)) return;
    if (existing) return void res.json(existing);
    const user = signedIn(res);
    const keep = async (booking: Booking): Promise<Booking> => {
      if (accounts && user) return keepTrip(accounts, store, user, booking);
      await store.saveBooking(booking);
      return booking;
    };
    const itinerary = await store.itinerary(itineraryId);
    if (!itinerary) return fail(res, 410, 'ITINERARY_EXPIRED', 'These fares have expired. Plan the trip again.');

    if (!details) {
      const booking = openChecklist(itinerary, { uberClientId });
      try {
        await keep(booking);
      } catch (error) {
        // Two presses at the same moment both get here, and the database takes only the first.
        const first = await store.bookingFor(itineraryId);
        await accounts?.removeTrip(booking.id);
        if (!first) throw error;
        return void res.json(first);
      }
      return void res.status(201).json(booking);
    }

    const { traveler, simulateFailureSegmentId } = details;
    const booking = agent.open(itinerary, traveler);
    const failing = segmentsOf(itinerary).find((s) => s.id === simulateFailureSegmentId);
    if (failures && failing) failures.arm(keyFor(booking, failing));
    await keep(booking);
    // Booking takes a while, so it carries on after the response. The web app polls for progress.
    agent.run(booking, (b) => store.saveBooking(b)).catch((error: unknown) => {
      console.error(`Booking ${booking.id} stopped unexpectedly:`, error);
      booking.status = 'needs_attention';
      return store.saveBooking(booking);
    });
    res.status(202).json(booking);
  });

  /**
   * The simulated checkout. It takes one of the app's own test cards, books every part with the pretend providers and
   * emails the results to the account's own address. Nothing is saved until the outcome is known.
   */
  app.post('/api/itineraries/:id/checkout', limit('account'), async (req, res) => {
    if (!checkout || !accounts || !mailer) return fail(res, 404, 'NOT_FOUND', 'The simulated checkout is not set up.');
    const user = signedIn(res);
    if (!user) return fail(res, 401, 'SIGN_IN', 'Sign in to check out. The emails go to your account’s address.');
    if (!user.confirmed) return fail(res, 403, 'NOT_CONFIRMED', 'Confirm your email address first.');
    const given = checkoutRequest.parse(req.body);
    const id = req.params.id as string;
    const existing = await store.bookingFor(id);
    // Pressing Pay twice pays once.
    if (existing?.payment && await accounts.ownerOf(existing.id) === user.id) return void res.json(existing);
    const itinerary = await changeable(id, res);
    if (!itinerary) return;
    if (itinerary.held) return fail(res, 409, 'NOT_ALLOWED', 'Part of this trip is really booked, so it cannot go through a simulated checkout.');
    const { totalFare } = itinerary;
    if (given.total.amountMinor !== totalFare.amountMinor || given.total.currency !== totalFare.currency) {
      return fail(res, 409, 'PRICE_CHANGED', 'The total has changed since this page was opened. Go back to the trip to see it.');
    }
    const card = TEST_CARDS.find((c) => c.id === given.card)!;
    if (card.outcome === 'declined') return fail(res, 402, 'CARD_DECLINED', 'The test card was declined, as it is meant to be. Use another one.', 'number');
    if (checkouts.take(user.id)) return fail(res, 429, 'TOO_MANY', 'You made 10 test payments today. Try again tomorrow.');
    const booking = await payAndBook(agent, itinerary, { name: given.name, email: user.email }, card);
    if (booking.status === 'confirmed') booking.emails = emailsFor(booking, given.locale);
    // Two presses at the same moment both get here, and only the first one counts.
    const first = await store.bookingFor(id);
    if (first) return void (await isPrivate(first, res) || res.json(first));
    try {
      await keepTrip(accounts, store, user, booking);
    } catch (error) {
      const other = await store.bookingFor(id);
      await accounts.removeTrip(booking.id);
      if (!other) throw error;
      return void (await isPrivate(other, res) || res.json(other));
    }
    // The payment stands without its emails, and the page can send them again.
    await sendEmails(booking, user.email, (m) => mailer.send(m), given.locale).catch((error: unknown) => console.error('Not every checkout email was sent.', (error as Error).message));
    await store.saveBooking(booking);
    res.status(201).json(booking);
  });

  /** Sends the checkout emails that did not go out. */
  app.post('/api/bookings/:id/checkout-emails', limit('account'), async (req, res) => {
    const { locale } = z.object({ locale: z.string().max(40).optional() }).parse(req.body ?? {});
    const booking = await store.booking(req.params.id as string);
    const user = signedIn(res);
    if (!mailer || !user || !booking?.emails) return fail(res, 404, 'NOT_FOUND', 'There are no emails to send for this trip.');
    try {
      await sendEmails(booking, user.email, (m) => mailer.send(m), locale);
    } finally {
      await store.saveBooking(booking);
    }
    res.json(booking);
  });

  app.get('/api/bookings/:id', async (req, res) => {
    const booking = await store.booking(req.params.id);
    if (!booking) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    res.json(booking);
  });

  /** Deletes the trip for good. Nothing on the other sites is cancelled. */
  app.delete('/api/bookings/:id', async (req, res) => {
    const booking = await store.booking(req.params.id);
    if (booking?.status === 'in_progress') return fail(res, 409, 'NOT_ALLOWED', 'This trip is being booked right now. Wait until that has finished.');
    if (!await store.deleteBooking(req.params.id)) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    await accounts?.removeTrip(req.params.id);
    res.json({ deleted: true });
  });

  const sendTicket = ticketSender(accounts && mailer, fail);
  app.post('/api/bookings/:id/email', async (req, res) => {
    const booking = await store.booking(req.params.id);
    if (!booking) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    await sendTicket(req, res, booking);
  });

  app.post('/api/bookings/:id/segments/:segmentId', async (req, res) => {
    const { paid, ...report } = segmentReport.parse(req.body);
    const booking = await store.booking(req.params.id);
    if (!booking || booking.mode !== 'links') return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    if (!reportSegment(booking, req.params.segmentId, { ...report, ...(paid ? { paid: money(paid.amount, paid.currency) } : {}) })) {
      return fail(res, 409, 'NOT_ALLOWED', 'That part of the trip has changed since. Reload the page.');
    }
    await store.saveBooking(booking);
    res.json(booking);
  });

  /** Looks up a flight's price again before the traveller pays, on the site they will book it on. */
  const checkPrice = async (booking: Booking, segmentId: string): Promise<Booking> => {
    const flight = flightToCheck(booking, segmentId);
    if (!flight) return booking;
    const { request } = booking.itinerary;
    const again = usesFoundPrice(flight) || !recheckedOn(flight) ? planner.findAgain(flight, request)
      : airlinePrices ? airlinePrices.check(flight, partyOf(request), { fresh: true }) : Promise.reject(new Error('Airline prices are not set up.'));
    const found = await again.catch((error: unknown) => {
      console.error(`A price could not be checked again. ${(error as Error).message}`);
      return 'failed' as const;
    });
    // Read again, because the traveller may have changed something meanwhile.
    const current = await store.booking(booking.id);
    if (!current) return booking;
    recordPriceCheck(current, segmentId, found);
    await store.saveBooking(current);
    return current;
  };

  app.post('/api/bookings/:id/segments/:segmentId/price', priceLimit, async (req, res) => {
    const booking = await store.booking(req.params.id as string);
    if (!booking || booking.mode !== 'links') return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    res.json(await checkPrice(booking, req.params.segmentId as string));
  });

  /** Another plan for a booking that did not work out, keeping what is already booked. */
  const replan = async (booking: Booking): Promise<Itinerary> => {
    const fresh = await planner.plan(booking.itinerary.request, servicesToAvoid(booking));
    const held = booking.mode === 'links' ? heldBookings(booking) : [];
    const itinerary = { ...repeatSwitches(booking.itinerary, await planner.keepPicks(booking.itinerary, repeatFlights(booking.itinerary, fresh))), replaces: booking.id, ...(held.length ? { held } : {}) };
    await store.saveItinerary(itinerary);
    return itinerary;
  };

  /** A question about the trip on screen, or a change to it, in the traveller's own words. */
  app.post('/api/assistant', limit('assistant'), async (req, res) => {
    const { message, conversationId, itineraryId, bookingId } = assistantMessage.parse(req.body);
    if (!assistant) return fail(res, 404, 'NOT_FOUND', 'Typed questions are not set up.');
    const booking = bookingId ? await store.booking(bookingId) : undefined;
    const itinerary = !bookingId && itineraryId ? await changeable(itineraryId, res) : undefined;
    if (res.headersSent) return;
    if (await isPrivate(booking, res)) return;
    if (!booking && !itinerary) return fail(res, 404, 'NOT_FOUND', 'Plan a trip first.');
    if (booking && booking.mode !== 'links') return fail(res, 409, 'NOT_ALLOWED', 'The helper cannot change this booking.');
    const actions = new TripActions(booking ? { booking } : { itinerary: itinerary! }, { store, planner, checkPrice, replan });
    const answer = await assistant.reply(actions, message, conversationId);
    const { trip, changed } = actions;
    res.json({ ...answer, ...(!changed ? {} : 'booking' in trip ? { booking: trip.booking } : { itinerary: forWeb(trip.itinerary) }) });
  });

  /** A delay the traveller heard about. */
  app.post('/api/bookings/:id/delays', async (req, res) => {
    const { segmentId, leg, minutes, cancelled } = delayReport.parse(req.body);
    const booking = await store.booking(req.params.id);
    if (!booking) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    if (!enterDelay(booking, segmentId, leg, minutes, cancelled)) return fail(res, 404, 'NOT_FOUND', 'That flight or train is not part of this trip.');
    await store.saveBooking(booking);
    res.json(booking);
  });

  app.post('/api/bookings/:id/status', priceLimit, async (req, res) => {
    const booking = await store.booking(req.params.id as string);
    if (!booking) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    const found = await statusChecker?.check(booking) ?? {};
    // Read again, because the traveller may have changed something meanwhile.
    const current = await store.booking(booking.id);
    if (!current) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    if (Object.keys(found).length) {
      current.running = { ...current.running, ...found };
      await store.saveBooking(current);
    }
    res.json(current);
  });

  app.post('/api/bookings/:id/replan', planLimit, async (req, res) => {
    const booking = await store.booking(req.params.id as string);
    if (!booking) return fail(res, 404, 'NOT_FOUND', 'There is no booking with that ID.');
    // On other sites only the traveller can cancel, so a new plan does not wait for it.
    const replannable = booking.mode === 'links' ? booking.failure !== undefined : booking.status === 'rolled_back';
    if (!replannable) {
      return fail(res, 409, 'NOT_ROLLED_BACK', 'Only a booking that failed and was fully cancelled can be re-planned.');
    }
    res.status(201).json(forWeb(await replan(booking)));
  });

  app.use('/api', (_req, res) => fail(res, 404, 'NOT_FOUND', 'Unknown API path.'));

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof PlanError) return fail(res, 422, error.code, error.message, error.field);
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]!;
      return fail(res, 400, 'INVALID_REQUEST', issue.message, issue.path.join('.'));
    }
    if (error instanceof MailError) return fail(res, 502, 'EMAIL_FAILED', error.message);
    if (error instanceof GeocoderError) {
      return fail(res, 502, 'GEOCODER_UNAVAILABLE', `Address search is not working right now. ${error.message}`);
    }
    if (error instanceof SyntaxError && 'status' in error) return fail(res, 400, 'INVALID_REQUEST', 'The request is not valid JSON.');
    // Express marks a request it could not read, such as one that is too large.
    const status = error instanceof Error && 'status' in error ? Number(error.status) : 500;
    if (status === 413) return fail(res, 413, 'TOO_LARGE', 'The request is too large.');
    if (status >= 400 && status < 500) return fail(res, status, 'INVALID_REQUEST', 'The request is not valid.');
    console.error(error);
    fail(res, 500, 'INTERNAL', 'Something went wrong on the server.');
  });
  return app;
}
