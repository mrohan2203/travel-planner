import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { TestCardId } from '../../shared/testCards.ts';
import type { Account, AppConfig, Booking, Direction, HeldBooking, Itinerary, PriceWatch, Traveler, TripRequest } from '../../shared/types.ts';
import { ANY_TIME, goesTo, journeyName, tripKey } from '../../shared/trip.ts';
import { AccountDialog, type AccountStep } from './AccountDialog.tsx';
import { AccountPage, isPast } from './AccountPage.tsx';
import { ApiError, changeCosts, checkOut, checkPrice, chooseFlight, deleteBooking, emailTicket, enterDelay, getAccount, getBooking, getConfig, getMoreFlights, getWatches, keepTrip, pickFlight, planTrip, refreshStatus, replan, reportSegment, sendCheckoutEmails, signOut, startBooking, stopTracking, switchSegment, trackPrice } from './api.ts';
import { BookingForm } from './BookingForm.tsx';
import { BookingView } from './BookingView.tsx';
import { CheckoutView } from './CheckoutView.tsx';
import { ChecklistView } from './ChecklistView.tsx';
import { Explore } from './Explore.tsx';
import { FlightResults, flightInShort, Stepper, type ListView } from './FlightResults.tsx';
import { clockDate, MODE_LABEL } from './format.ts';
import { Helper } from './Helper.tsx';
import { JourneyView } from './JourneyView.tsx';
import { closeDialogs, glide, type Way } from './motion.ts';
import { usePages } from './pages.ts';
import { PriceTracker, watchOf } from './PriceTracker.tsx';
import { ReachMap } from './ReachMap.tsx';
import { kmBetween, RouteMap, TripSummary, WorldMap } from './TripHeader.tsx';
import { TicketEmail } from './TicketEmail.tsx';
import { TripDay } from './TripDay.tsx';
import { DEFAULT_HOUR_USD, TIME_WORTH_ON } from './TripExtras.tsx';
import { WeekStrip } from './WeekStrip.tsx';
import { TripForm, type FieldError } from './TripForm.tsx';

const POLL_MS = 400;
/** The booking ID lives in the address bar, so a reload brings the confirmation back. */
const bookingInUrl = () => new URLSearchParams(location.hash.slice(1)).get('booking');
const accountInUrl = () => location.hash === '#account';
const dayInUrl = () => new URLSearchParams(location.hash.slice(1)).has('day');

/** Kept in this browser, so the traveller sets each of these once. */
function saved(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* Private windows can refuse. It still applies until the page closes. */ }
}
function savedNumber(key: string, otherwise: number): number {
  const value = saved(key);
  return value === null || !Number.isFinite(Number(value)) ? otherwise : Number(value);
}
const [HOUR_KEY, CARD_KEY, TRIP_KEY] = ['hourValueUsd', 'cardFeePercent', 'lastTrip'] as const;

const toFieldError = (e: unknown): FieldError =>
  e instanceof ApiError ? { field: e.field, message: e.message } : { message: 'Something went wrong. Try again.' };

/** Says what the traveller booked for the last plan, and whether this one still uses it. */
function Held({ itinerary, held }: { itinerary: Itinerary; held: HeldBooking[] }) {
  const segments = itinerary.journeys.flatMap((j) => j.segments);
  const used = (h: HeldBooking) => segments.some((s) => s.serviceKey === h.segment.serviceKey && s.departAt === h.segment.departAt);
  const names = (list: HeldBooking[]) => list.map(({ segment: s }) => `${MODE_LABEL[s.mode].toLowerCase()} (${s.serviceName})`).join(', ');
  const [kept, dropped] = [held.filter(used), held.filter((h) => !used(h))];
  return (
    <p className="notice">
      {kept.length > 0 && `Already booked and still used: ${names(kept)}. `}
      {dropped.length > 0 && `Booked but not used in this plan: ${names(dropped)}. You would need to cancel or change ${dropped.length > 1 ? 'them' : 'it'}.`}
    </p>
  );
}

/** Which part of planning is on screen: the list of flights for one journey, or the whole trip. */
interface Stage {
  /** Undefined for the whole trip. */
  list?: Direction;
  /** The traveller came from the whole trip, and goes back there after picking. */
  back?: boolean;
  /** The journeys that the traveller has picked a flight for, or left as they are. */
  done: Direction[];
}
const REVIEW: Stage = { done: [] };
/** Journeys whose flight can still be picked from a list. */
const withLists = ({ journeys, held }: Itinerary): Direction[] => (held ? [] : journeys.filter((j) => (j.flightList?.length ?? 0) > 1).map((j) => j.direction));

/** The flight that the journey is built around, as it is in the list. */
const flightOf = ({ journeys }: Itinerary, direction: Direction) => {
  const journey = journeys.find((j) => j.direction === direction);
  const flight = journey?.segments.find((s) => s.mode === 'flight');
  return journey?.flightList?.find((f) => f.offerId === flight?.offerId) ?? flight;
};

/** What it takes to show a page again when the traveller goes back to it. */
interface Page { itinerary: Itinerary | null; booking: Booking | null; stage: Stage; paying?: string; accountPage: boolean; day: boolean; exploring: boolean; loading: boolean }
const HOME: Page = { itinerary: null, booking: null, stage: REVIEW, accountPage: false, day: false, exploring: false, loading: false };
const [HOME_NAME, LOADING_NAME] = ['home', 'loading'] as const;

/** Trips shorter than this may not have a flight, so no flight prices are promised while they load. */
const SURE_TO_FLY_KM = 1000;

/** Stands in for the results while the same page loads another search. */
function Reloading({ request, first }: { request: TripRequest; first?: boolean }) {
  const day = (date: string) => clockDate(`${date}T12:00`);
  const flies = kmBetween([request.origin.lon, request.origin.lat], [request.destination.lon, request.destination.lat]) > SURE_TO_FLY_KM;
  return (
    <section className="reloading" aria-busy="true">
      <h2 role="status">{first ? 'Finding the best ways for ' : 'Loading results for '}{day(request.departDate)}{request.returnDate && ` to ${day(request.returnDate)}`}…</h2>
      {first && flies && <div className="reloading-top" aria-hidden="true"><span /><span /></div>}
      <div aria-hidden="true">{[0, 1, 2, 3].map((n) => <span key={n} />)}</div>
    </section>
  );
}

/** What the traveller is asked to sign in for, and what happens next. */
interface Asking {
  start: AccountStep;
  reason?: string;
  mustConfirm: boolean;
  /** Undefined when they closed it without finishing. */
  finish: (account?: Account) => void;
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [startError, setStartError] = useState('');
  const [itinerary, setItinerary] = useState<Itinerary | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [traveler, setTraveler] = useState<Traveler>({ name: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FieldError | null>(null);
  const [hourUsd, setHourUsd] = useState(() => (TIME_WORTH_ON ? savedNumber(HOUR_KEY, DEFAULT_HOUR_USD) : DEFAULT_HOUR_USD));
  const changeHour = (usd: number) => {
    setHourUsd(usd);
    save(HOUR_KEY, String(usd));
  };
  const [day, setDay] = useState(dayInUrl);
  /** A trip that was opened before and is not over, offered on the first screen. */
  const [upcoming, setUpcoming] = useState<Booking | null>(null);
  /** The last trip asked for. The form starts from it, and formKey makes the form start again. */
  const [asked, setAsked] = useState<TripRequest>();
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState(false);
  /** The first of the seven days on the price strip, kept when one of them is planned. */
  const [weekStart, setWeekStart] = useState<string>();
  const [account, setAccount] = useState<Account | null>(null);
  const [accountPage, setAccountPage] = useState(false);
  /** Looking for a place to go instead of planning a trip to one. */
  const [exploring, setExploring] = useState(false);
  const [stage, setStage] = useState<Stage>(REVIEW);
  /** The trip being planned while another one is on screen. The page stays, and its results load again. */
  const [replanning, setReplanning] = useState<TripRequest | null>(null);
  /** The error is about a day picked from the week, so it shows there. */
  const [dayFailed, setDayFailed] = useState(false);
  /** True when the next plan should not move the page. */
  const keepPlace = useRef(false);
  const [watches, setWatches] = useState<PriceWatch[]>([]);
  const [asking, setAsking] = useState<Asking | null>(null);
  /** The simulated checkout is on screen, for the itinerary with this ID. */
  const [paying, setPaying] = useState<string>();
  const results = useRef<HTMLDivElement>(null);
  /** False until the trip or account in the address bar is open. */
  const [ready, setReady] = useState(false);
  const [opening] = useState(() => Boolean(bookingInUrl()) || accountInUrl());
  /** Changes when the traveller goes back or forward, so that an answer they no longer wait for does not move them. */
  const moves = useRef(0);
  const attempts = useRef(0);
  /** Going back shows a page where it was left, so it must not scroll to its top. */
  const returning = useRef(false);
  /** The newest version of each plan and booking, whichever page they were last seen on. */
  const newest = useRef(new Map<string, Itinerary | Booking>());
  if (itinerary) newest.current.set(itinerary.id, itinerary);
  if (booking) newest.current.set(booking.id, booking);
  /** Plans that are booked and trips that are deleted. Back does not lead to them. */
  const closed = useRef(new Set<string>());
  /** The filters, order and length of each list of flights, for when the traveller comes back to it. */
  const listViews = useRef(new Map<string, ListView>());

  /** Resolves with the account once the traveller is signed in, or with undefined when they would rather not. */
  const askToSignIn = useCallback((start: AccountStep, reason?: string, mustConfirm = false) => new Promise<Account | undefined>((resolve) => {
    const mine: Asking = { start, reason, mustConfirm, finish: (got) => {
      resolve(got);
      void closeDialogs().then(() => setAsking((now) => (now === mine ? null : now)));
    } };
    setAsking(mine);
  }), []);

  const load = useCallback(async () => {
    setStartError('');
    try {
      const settings = await getConfig();
      const who = settings.accounts ? await getAccount() : null;
      setAccount(who);
      setConfig(settings);
      if (accountInUrl() && who) setAccountPage(true);
      const id = bookingInUrl();
      if (id) {
        const open = () => getBooking(id).then(setBooking);
        await open().catch(async (e: unknown) => {
          const isPrivate = e instanceof ApiError && e.code === 'SIGN_IN' && settings.accounts;
          if (!isPrivate || !(await askToSignIn('sign-in', e.message))) return;
          await open().catch((problem: Error) => setError({ message: problem.message }));
        });
      }
      const last = !id && saved(TRIP_KEY);
      if (last) {
        const trip = await getBooking(last).catch(() => null);
        if (trip && !trip.failure && Date.parse(trip.itinerary.journeys.at(-1)!.arriveAt) > Date.now()) setUpcoming(trip);
      }
      setReady(true);
    } catch (e) {
      setStartError((e as Error).message);
    }
  }, [askToSignIn]);
  useEffect(() => void load(), [load]);

  const inProgress = booking?.status === 'in_progress' ? booking.id : null;
  useEffect(() => {
    if (!inProgress) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      // A dropped poll is not a failed booking, so just ask again.
      const latest = await getBooking(inProgress).catch(() => null);
      if (stopped) return;
      if (latest) setBooking(latest);
      timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [inProgress]);

  // The first flights are on screen quickly, and the rest are added when they are found.
  const unfinished = itinerary?.moreToCome && !booking ? itinerary : null;
  const settled = !stage.list || stage.back === true || stage.done.length > 0;
  /** While it is open, the plan itself can still change for a better one. */
  const [searching, setSearching] = useState<'open' | 'settled' | null>(null);
  useEffect(() => {
    if (!unfinished) return;
    let stopped = false;
    setSearching(settled ? 'settled' : 'open');
    // A change made meanwhile wins. It leads to another round, which has most of the answers already.
    getMoreFlights(unfinished.id, settled).then((all) => { if (!stopped) setItinerary((now) => (now === unfinished ? all : now)); }, () => {})
      .finally(() => { if (!stopped) setSearching(null); });
    return () => { stopped = true; setSearching(null); };
    // Moving to another step is no reason to ask again.
  }, [unfinished]);

  /** The first search is on its way, and the results page is already open for it. */
  const loading = replanning !== null && !itinerary && !booking && !accountPage;
  const atPayment = itinerary !== null && !booking && paying === itinerary.id;
  const shown = accountPage ? 'account' : booking ? `booking ${booking.id} ${day}` : itinerary ? `${itinerary.id} ${atPayment ? 'pay' : stage.list ?? ''}` : loading ? LOADING_NAME : exploring ? 'explore' : HOME_NAME;

  const showPage = (page: Page) => {
    const plan = page.itinerary && ((newest.current.get(page.itinerary.id) as Itinerary | undefined) ?? page.itinerary);
    // Back on the first screen, the form still holds the trip.
    if (plan?.id !== itinerary?.id) {
      if (!plan && itinerary) setAsked(itinerary.request);
      setFormKey((n) => n + 1);
      setWeekStart(undefined);
    }
    setItinerary(plan);
    setBooking(page.booking && ((newest.current.get(page.booking.id) as Booking | undefined) ?? page.booking));
    setStage(page.stage);
    setPaying(page.paying);
    setAccountPage(page.accountPage);
    setDay(page.day);
    setExploring(page.exploring);
    setReplanning(null);
    setEditing(false);
    setError(null);
    setDayFailed(false);
    setBusy(false);
  };
  const pages = usePages<Page>({
    ready, name: shown, state: { itinerary, booking, stage, paying, accountPage, day, exploring, loading },
    url: accountPage ? '#account' : booking ? `#booking=${booking.id}${day ? '&day=1' : ''}` : location.pathname,
    // A finished payment cannot be made again, and a search that is over has nothing to show.
    replaces: (left) => left === LOADING_NAME || (booking !== null && itinerary !== null && left === `${itinerary.id} pay`),
    onReturn: (page, y, back, animated) => {
      moves.current++;
      attempts.current++;
      const gone = page.loading || (page.accountPage && !account) || (page.booking ? closed.current.has(page.booking.id) : page.itinerary !== null && closed.current.has(page.itinerary.id));
      const show = () => { returning.current = true; showPage(gone ? HOME : page); };
      const settle = () => { returning.current = false; scrollTo(0, gone ? 0 : y); };
      if (animated) { flushSync(show); settle(); } else void glide(show, back ? 'back' : 'forward', settle);
      return gone ? HOME_NAME : undefined;
    },
  });

  // Bring a new page into view, and leave the traveller where they are when its start is already on screen.
  const before = useRef(shown);
  useLayoutEffect(() => {
    const [stay, was] = [keepPlace.current, before.current];
    keepPlace.current = false;
    before.current = shown;
    if (stay || returning.current || shown === was || was === LOADING_NAME) return;
    if (shown === HOME_NAME || shown === 'explore' || shown === LOADING_NAME) scrollTo(0, 0);
    results.current?.focus({ preventScroll: true });
    if (results.current && results.current.getBoundingClientRect().top < 0) results.current.scrollIntoView({ block: 'start' });
  }, [shown]);

  const attempt = async (work: () => Promise<void>) => {
    const turn = ++attempts.current;
    setBusy(true);
    setError(null);
    setDayFailed(false);
    try {
      await work();
    } catch (e) {
      // Signed out somewhere else, or after 30 days.
      if (e instanceof ApiError && e.code === 'SIGN_IN') setAccount(null);
      if (turn === attempts.current) setError(toFieldError(e));
    } finally {
      if (turn === attempts.current) setBusy(false);
    }
  };
  // The switch in the list of flights shows whether this trip's price is tracked.
  const watching = account?.email;
  useEffect(() => {
    setWatches([]);
    if (watching) getWatches().then(setWatches, () => { /* The switch then shows as off. Turning it on finds the same watch. */ });
  }, [watching]);

  const showItinerary = (next: Itinerary) => {
    setItinerary(next);
    setStage({ list: withLists(next)[0], done: [] });
    setAccountPage(false);
    setBooking(null);
    setUpcoming(null);
    setDay(false);
    setExploring(false);
    setEditing(false);
    setPaying(undefined);
  };
  const openPlan = (next: Itinerary) => glide(() => showItinerary(next), 'forward');
  const showDay = (trip: Booking, open: boolean, way: Way = 'forward') => glide(() => {
    setBooking(trip);
    setAccountPage(false);
    setDay(open);
  }, way);
  /** `inPlace` keeps the traveller where they are: on the list, or on the whole trip. `prepare` changes what else has to change with it. */
  const plan = (request: TripRequest, inPlace = false, prepare?: () => void) => attempt(async () => {
    const move = ++moves.current;
    const again = itinerary !== null;
    // The results page opens at once, so that the wait is spent there.
    await glide(() => { prepare?.(); setReplanning(request); }, again ? 'same' : 'forward');
    try {
      const next = await planTrip({ ...request, hourValueUsd: hourUsd, cardFeePercent: savedNumber(CARD_KEY, 0) });
      if (move !== moves.current) return;
      await glide(() => {
        keepPlace.current = inPlace && again;
        showItinerary(next);
        setFormKey((n) => n + 1);
        if (inPlace && again && !stage.list) setStage({ done: withLists(next) });
        setReplanning(null);
      });
    } catch (e) {
      if (move !== moves.current) return;
      await glide(() => { setReplanning(null); setDayFailed(inPlace && again); }, again ? 'same' : 'back');
      throw e;
    }
  });
  const book = (simulateFailureSegmentId?: string) => attempt(async () => {
    const started = await startBooking({ itineraryId: itinerary!.id, ...(config?.bookingMode === 'simulate' ? { traveler, simulateFailureSegmentId } : {}) });
    closed.current.add(itinerary!.id);
    save(TRIP_KEY, started.id);
    await showDay(started, false);
  });
  const openCheckout = () => void glide(() => { setError(null); setPaying(itinerary!.id); }, 'forward');
  /** Pays for the trip. Anyone can look at the payment page, but the emails need an account to go to. */
  const pay = (trip: Itinerary, name: string, card: TestCardId) => attempt(async () => {
    const who = account?.confirmed ? account : await askToSignIn(account ? 'confirm' : 'sign-in', 'Sign in to finish. The confirmation and tickets are emailed to your account’s address.', true);
    if (!who?.confirmed) return;
    const paid = await checkOut(trip.id, { name, card, total: trip.totalFare });
    closed.current.add(trip.id);
    await showDay(paid, false);
  });
  /** Plans a trip that was not typed into the form, so the form has to catch up. */
  const planOther = (request: TripRequest, start?: string) => {
    void plan(request, start !== undefined, () => {
      setAccountPage(false);
      setAsked(request);
      setWeekStart(start);
      if (!itinerary) setFormKey((n) => n + 1);
    });
  };
  /** On to the next list that has not been seen, or to the whole trip. */
  const goOn = (trip: Itinerary, from: Direction) => {
    const done = [...stage.done.filter((d) => d !== from), from];
    setStage({ list: stage.back ? undefined : withLists(trip).find((d) => !done.includes(d)), done });
  };
  const track = (on: boolean) => attempt(async () => {
    const watch = watchOf(watches, itinerary!);
    if (!on) return watch && setWatches(await stopTracking(watch.id));
    if (!account && !(await askToSignIn('sign-in', 'Sign in to track the price of this trip.'))) return;
    setWatches(await trackPrice(itinerary!.id));
  });
  const forget = (id: string) => attempt(async () => {
    await deleteBooking(id);
    closed.current.add(id);
    try { localStorage.removeItem(TRIP_KEY); } catch { /* Nothing was saved. */ }
    newTrip();
  });
  const clearPage = () => {
    setAccountPage(false);
    setBooking(null);
    setItinerary(null);
    setPaying(undefined);
    setReplanning(null);
    setExploring(false);
    setError(null);
    setDay(false);
  };
  const newTrip = () => void glide(() => { clearPage(); setAsked(undefined); }, 'back');
  /** To the first screen, with the trip still in the form. */
  const goHome = () => {
    moves.current++;
    attempts.current++;
    void glide(() => {
      const trip = replanning ?? (booking ? undefined : itinerary?.request);
      clearPage();
      setBusy(false);
      if (trip) { setAsked(trip); setFormKey((n) => n + 1); }
    }, 'back');
  };
  const openAccountPage = () => void glide(() => { clearPage(); setAccountPage(true); }, 'forward');
  /** Leaves nothing of the account on the screen, or in a browser that someone else may use next. */
  const leaveAccount = () => {
    setAccount(null);
    setUpcoming(null);
    pages.forget();
    newest.current.clear();
    try { localStorage.removeItem(TRIP_KEY); } catch { /* Nothing was saved. */ }
    newTrip();
  };
  const keep = async (trip: Booking) => {
    const kept = trip.inAccount ? trip : await keepTrip(trip.id);
    setBooking((now) => (now?.id === kept.id ? { ...now, inAccount: true } : now));
  };
  const sendTicket = async (trip: Booking): Promise<string | undefined> => {
    const ready = account?.confirmed ? account : await askToSignIn(account ? 'confirm' : 'sign-in', 'Sign in to have your ticket emailed. The trip is saved to your account too.', true);
    if (!ready?.confirmed) return undefined;
    await keep(trip);
    return emailTicket(trip.id);
  };
  const lists = itinerary ? withLists(itinerary) : [];
  const choosing = itinerary?.journeys.find((j) => j.direction === stage.list && lists.includes(j.direction));
  const canPay = Boolean(config?.checkout && itinerary && !itinerary.held);
  const openStep = (next: Stage, way: Way) => void glide(() => { setError(null); setPaying(undefined); setStage(next); }, way);
  /** Lists come first, then the whole trip, then the payment. */
  const place = (list?: Direction) => (list ? lists.indexOf(list) : lists.length);
  const placeNow = atPayment ? lists.length + 1 : place(stage.list);
  const stepper = itinerary && (lists.length > 0 || canPay) && (
    <Stepper busy={busy} steps={[
      ...lists.map((d) => ({
        key: d, name: itinerary.request.tripType === 'multi-city' ? journeyName(d, itinerary.request) : d === 'return' ? 'Returning flight' : 'Departing flight', current: !atPayment && stage.list === d,
        detail: replanning ? undefined : stage.done.includes(d) || !stage.list ? flightInShort(flightOf(itinerary, d)) : 'Choose a flight',
        onOpen: () => openStep({ ...stage, list: d, back: !stage.list || stage.back }, place(d) < placeNow ? 'back' : 'forward'),
      })),
      { key: 'review', name: 'Whole trip', detail: 'Door to door', current: !atPayment && !stage.list, onOpen: () => openStep({ done: lists }, atPayment ? 'back' : 'forward') },
      ...(canPay ? [{ key: 'payment', name: 'Payment', detail: 'Simulated, with a test card', current: atPayment, onOpen: choosing || replanning || searching === 'open' ? undefined : openCheckout }] : []),
    ]} />
  );
  const ticket = booking && config?.accounts && (
    <TicketEmail
      key={booking.id} booking={booking} account={account} email={config.email} onSend={() => sendTicket(booking)}
      onKeep={() => void (async () => {
        if (account || await askToSignIn('sign-in', 'Sign in to save this trip. Then only you can open it.')) await attempt(() => keep(booking));
      })()}
    />
  );

  /** What is asked for, once there is a page for it. */
  const trip = booking || accountPage ? undefined : loading ? replanning! : itinerary ? replanning ?? itinerary.request : undefined;
  /** The form is put away while it is worked on, and comes back when that fails. */
  const formOpen = editing && !replanning;
  /** A trip or account from the address bar is still on its way. */
  const early = opening && !ready && !booking && !accountPage && !startError;

  return (
    <>
      <header className={`hero${booking || accountPage || early ? ' compact' : trip ? ` planned${choosing || loading || atPayment ? ' choosing' : ''}` : ' home'}`}>
        {!booking && !accountPage && !early && (trip ? !formOpen && <RouteMap itinerary={itinerary} request={trip} /> : <WorldMap />)}
        <div className="wrap">
          <div className="top"><h1><button type="button" className="home-link" disabled={shown === HOME_NAME} onClick={goHome}><svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><path className="mark-line" d="M9 23 23 9" /><circle cx="8" cy="24" r="5" /><path d="M19 3h10v10H19z" /></svg>Door to Door</button></h1>
            {config?.accounts && (account
              ? <button type="button" className="on-band" aria-current={accountPage ? 'page' : undefined} onClick={openAccountPage}>My trips</button>
              : <button type="button" className="on-band" onClick={() => void askToSignIn('sign-in')}>Sign in</button>)}
          </div>
          {!booking && !trip && !accountPage && !early && (
            <>
              <p className="headline">Plan the whole trip, door to door</p>
              <p className="lede">Cabs, trains and flights between two addresses, with one total for all of it.</p>
            </>
          )}
          {!booking && !accountPage && trip && <TripSummary request={trip} editing={formOpen} onEdit={loading ? goHome : () => void glide(() => setEditing(!editing))} />}
          {config && !booking && !accountPage && !early && (
            <div hidden={trip ? !formOpen : exploring}>
              <TripForm key={formKey} config={config} initial={itinerary?.request ?? asked} busy={busy} error={itinerary && !editing ? null : error} onSubmit={(request) => plan(request, false, () => { setWeekStart(undefined); setAsked(request); })} />
            </div>
          )}
          {config && !booking && !accountPage && !trip && !early && (exploring
            ? <ReachMap config={config} busy={busy} onPlan={planOther} onClose={() => void glide(() => { setExploring(false); setError(null); }, 'back')} />
            : <p className="reach-offer">No destination yet? <button type="button" className="on-band" onClick={() => void glide(() => setExploring(true), 'forward')}>How far can I get?</button></p>)}
          {upcoming && !booking && !trip && !accountPage && (
            <p className="upcoming">
              Your trip to <b>{goesTo(upcoming.itinerary.request)}</b>
              <button type="button" className="secondary" onClick={() => void showDay(upcoming, true)}>Open trip day</button>
              <button type="button" className="quiet" onClick={() => void showDay(upcoming, false)}>See bookings</button>
            </p>
          )}
          {startError && (
            <p className="error start-error" role="alert">{startError} <button className="quiet" onClick={() => void load()}>Try again</button></p>
          )}
        </div>
      </header>
      <main className="wrap" ref={results} tabIndex={-1}>
        {accountPage && account ? (
          <AccountPage
            account={account} config={config!} watches={watches} onWatches={setWatches} onTracked={(request) => planOther(request)} busy={busy} error={error?.message ?? null} onNewTrip={newTrip}
            onOpenTrip={(id) => void attempt(async () => showDay(await getBooking(id), false))}
            onSearch={(search) => {
              // A search saved while the form still had a time is planned for the whole day too.
              if (!isPast(search)) return planOther({ ...search.request, earliestTime: ANY_TIME, arriveBy: undefined });
              void glide(() => {
                clearPage();
                setAsked({ ...search.request, departDate: '', returnDate: undefined, more: search.request.more?.map((leg) => ({ ...leg, departDate: '' })) });
                setFormKey((n) => n + 1);
              }, 'forward');
            }}
            onConfirm={() => void askToSignIn('confirm', undefined, true)}
            onSignOut={() => void attempt(async () => { await signOut(); leaveAccount(); })} onDeleted={leaveAccount}
          />
        ) : booking && day ? (
          <TripDay
            booking={booking} statusSource={config?.flightStatus ?? null} busy={busy} error={error?.message ?? null}
            onDelay={(change) => void attempt(async () => setBooking(await enterDelay(booking.id, change)))}
            onRefresh={() => void refreshStatus(booking.id).then((b) => setBooking((now) => (now?.id === b.id ? b : now)), () => {})}
            onBack={() => void showDay(booking, false, 'back')}
          />
        ) : booking?.mode === 'links' ? (
          <ChecklistView
            key={booking.id} booking={booking} ticket={ticket} busy={busy} error={error?.message ?? null} onNewTrip={newTrip} onDelete={() => void forget(booking.id)} onTripDay={() => void showDay(booking, true)}
            onReport={(id, report) => attempt(async () => setBooking(await reportSegment(booking.id, id, report)))}
            onCheckPrice={(id) => checkPrice(booking.id, id).then((b) => setBooking((now) => (now?.id === b.id ? b : now)), () => {})}
            currencies={config?.currencies ?? [booking.itinerary.request.currency]}
            onReplan={() => attempt(async () => openPlan(await replan(booking.id)))}
          />
        ) : booking ? (
          <BookingView booking={booking} emailMode={config?.email ?? null} onSendEmails={() => void attempt(async () => setBooking(await sendCheckoutEmails(booking.id)))} ticket={booking.payment ? undefined : ticket} simulated={config?.mockProviders ?? true} busy={busy} error={error?.message ?? null} onReplan={() => attempt(async () => openPlan(await replan(booking.id)))} onNewTrip={newTrip} />
        ) : itinerary && atPayment ? (
          <>
            {stepper}
            <CheckoutView
              itinerary={itinerary} email={account?.confirmed ? account.email : undefined} outbox={config?.email === 'outbox'} busy={busy} error={error} onClearError={() => setError(null)}
              onBack={() => openStep(stage, 'back')}
              onPay={(name, card) => void pay(itinerary, name, card)}
            />
          </>
        ) : itinerary ? (
          <>
            {!replanning && itinerary.avoidedServices.length > 0 && (
              <p className="notice">This is a new plan without the service that could not be booked. Check the times and fare before you book.</p>
            )}
            {!replanning && itinerary.journeys.some((j) => j.segments.some((s) => s.quote.liveFailed)) && (
              <p className="notice">
                Live fares did not load, so these flights and prices are estimates. They may not be on sale that day.
                {/* Planning again starts afresh, so it is not offered once something is booked. */}
                {!itinerary.held && <> <button type="button" className="quiet" aria-disabled={busy} onClick={() => { if (!busy) void attempt(async () => openPlan(await planTrip({ ...itinerary.request, hourValueUsd: hourUsd, cardFeePercent: savedNumber(CARD_KEY, 0) }))); }}>{busy ? 'Trying…' : 'Try live fares again'}</button></>}
              </p>
            )}
            {itinerary.held && <Held itinerary={itinerary} held={itinerary.held} />}
            {stepper}
            {!itinerary.held && itinerary.weekPrices && <WeekStrip key={tripKey({ ...itinerary.request, departDate: '', returnDate: undefined })} itinerary={itinerary} chosen={(replanning ?? itinerary.request).departDate} start={weekStart} busy={busy} onChoose={planOther} />}
            {dayFailed && error && <p className="notice" role="alert">That day did not load, so nothing has changed. {error.message}</p>}
            {replanning && <Reloading key={tripKey(replanning)} request={replanning} />}
            {/* Hidden and not taken away, so that nothing is lost when the new search fails. */}
            <div hidden={replanning !== null}>
              {choosing ? (
                <FlightResults
                  key={`${tripKey({ ...itinerary.request, departDate: '', returnDate: undefined })} ${choosing.direction}`} itinerary={itinerary} journey={choosing} busy={busy} searching={searching !== null} error={editing || dayFailed ? null : error?.message ?? null}
                  pickedId={stage.back || stage.done.includes(choosing.direction) ? flightOf(itinerary, choosing.direction)?.offerId : undefined}
                  tracker={config?.accounts && config.liveFlights && choosing.flightList!.some((f) => f.quote.kind === 'live')
                    && <PriceTracker on={watchOf(watches, itinerary) !== undefined} confirmed={account?.confirmed ?? false} config={config} busy={busy || searching !== null} onChange={(on) => void track(on)} />}
                  onPick={(offerId, bags) => void attempt(async () => {
                    const move = moves.current;
                    const next = await pickFlight(itinerary.id, choosing.direction, offerId, bags);
                    newest.current.set(next.id, next);
                    if (move !== moves.current) return setItinerary((now) => (now?.id === next.id ? next : now));
                    await closeDialogs();
                    await glide(() => { setItinerary(next); goOn(next, choosing.direction); }, 'forward');
                  })}
                  onSkip={() => openStep({ done: lists }, 'forward')}
                  views={listViews.current}
                />
              ) : <div className="columns">
                <div>
                  {!itinerary.held && <Explore key={itinerary.id} itinerary={itinerary} busy={busy} value={{ usd: hourUsd, rate: itinerary.rates[itinerary.request.currency] ?? 1, onChange: changeHour }} onChoose={planOther} />}
                  {itinerary.journeys.map((j) => <JourneyView key={j.direction} journey={j} itinerary={itinerary} busy={busy} hourValue={{ usd: hourUsd, rate: itinerary.rates[itinerary.request.currency] ?? 1, onChange: changeHour }} onSwitch={(id) => attempt(async () => setItinerary(await switchSegment(itinerary.id, id)))} />)}</div>
                <BookingForm
                  key={itinerary.id} itinerary={itinerary} traveler={traveler} onTravelerChange={(t) => { setTraveler(t); setError(null); }}
                  onOtherSites={config?.bookingMode !== 'simulate'} simulated={config?.mockProviders ?? true} failureSimulation={config?.failureSimulation ?? false} busy={busy || searching === 'open'} error={dayFailed ? null : error} onBook={book} onCheckout={canPay ? openCheckout : undefined}
                  onCosts={(change) => void attempt(async () => {
                    setItinerary(await changeCosts(itinerary.id, change));
                    if ('cardFeePercent' in change) save(CARD_KEY, String(change.cardFeePercent));
                  })}
                />
              </div>}
            </div>
          </>
        ) : loading ? <Reloading request={replanning!} first /> : early ? <div className="reloading" aria-busy="true"><div aria-hidden="true"><span /><span /></div></div> : null}
      </main>
      {asking && config && (
        <AccountDialog
          start={asking.start} reason={asking.reason} account={account} email={config.email} mustConfirm={asking.mustConfirm}
          onAccount={setAccount} onDone={asking.finish} onClose={() => asking.finish(account ?? undefined)}
        />
      )}
      {config && !accountPage && (booking ? booking.mode === 'links' : itinerary && paying !== itinerary.id) && (
        <Helper
          trip={booking ? { booking } : { itinerary: itinerary! }} typed={config.assistant} busy={busy}
          onAction={async (action) => {
            try {
              if (action.kind === 'check') {
                const checked = await checkPrice(booking!.id, action.segmentId);
                setBooking((now) => (now?.id === checked.id ? checked : now));
                return { booking: checked };
              }
              const changed = await (action.kind === 'flight' ? chooseFlight(itinerary!.id, action.optionId) : switchSegment(itinerary!.id, action.segmentId));
              setItinerary(changed);
              return { itinerary: changed };
            } catch (e) {
              return toFieldError(e).message;
            }
          }}
          onAnswer={(answer) => {
            if (answer.booking) setBooking(answer.booking);
            if (answer.itinerary) {
              // A plan for other days or people is a new one, and the form has to follow it.
              if (answer.itinerary.id !== itinerary?.id || booking) { const next = answer.itinerary; void glide(() => { setAsked(next.request); setWeekStart(undefined); setFormKey((n) => n + 1); showItinerary(next); }, 'forward'); }
              else setItinerary(answer.itinerary);
            }
          }}
        />
      )}
      {config && (
        <footer className="wrap">
          {config.mockProviders && (
            <p>
              Airlines and train companies are real. {config.liveFlights ? `Flights are live from ${config.liveFlights} when it has an answer.` : 'Flight prices are estimates.'}{' '}
              Each fare says how it was worked out.{config.bookingMode === 'simulate' && ' Bookings are simulated.'}
            </p>
          )}
          <p>Addresses: {config.geocoder.attribution}, OpenStreetMap data under the Open Database License. Usual flight times: ADSB.lol contributors, under the Open Database License. Times are local to each place.</p>
          <details className="privacy">
            <summary>What is kept about you</summary>
            <p>
              A trip is saved on this app’s server once you check out: its places, dates and prices, the name you type and your account’s email address. The checkout is a simulation that takes test cards only, and no card number is sent or kept.
              {config.bookingMode === 'simulate' && ' With test bookings it also holds the name and email you type.'}
              {config.retentionDays ? ` It is deleted ${config.retentionDays} days after the trip, or when you press Delete this trip.` : ' It stays until you press Delete this trip.'}{' '}
              {config.accounts ? 'A trip saved to an account opens only for that account. Anyone with the link can open any other trip.' : 'Anyone with the link to a trip can open it.'}
            </p>
            {config.accounts && (
              <p>
                An account holds your email address, a scrambled form of your password that cannot be turned back, your trips, your last 100 searches and the trips whose price you track. A cookie keeps you signed in for 30 days. Deleting your account deletes all of it.
                {config.email === 'smtp' && ' Emails go out through this app’s mail provider.'}
              </p>
            )}
            <p>
              Addresses you search go to OpenStreetMap services. Airports, dates and the number of travellers go to {config.liveFlights ?? 'no one'}{config.airlinePrices && ' and to the airline price service'}.
              {config.assistant && ' Questions you type in the booking helper go to Anthropic with the trip.'} Your browser remembers your last trip and card fee. There are no ads or tracking.
            </p>
          </details>
        </footer>
      )}
    </>
  );
}
