import type { TestCardId } from '../../shared/testCards.ts';
import type { AirportSpots } from '../../shared/flightPath.ts';
import type { Account, AppConfig, AssistantAnswer, Booking, DayCheck, Direction, FlightDetails, Bags, GeocodeResult, Itinerary, Joiner, Money, PriceWatch, Reach, Rival, SavedSearch, SavedTrip, SegmentReport, Stopovers, Traveler, TripRequest, WeekPrices } from '../../shared/types.ts';

/** What the traveller says about a step. `paid` is typed in whole units, such as 548.20. */
export type StepReport = Omit<SegmentReport, 'paid'> & { paid?: { amount: number; currency: string } };

export class ApiError extends Error {
  readonly code: string;
  readonly field?: string;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.code = code;
    this.field = field;
  }
}

async function call<T>(path: string, options: { body?: unknown; signal?: AbortSignal; method?: 'DELETE' } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      signal: options.signal,
      ...(options.body === undefined
        ? { method: options.method }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError('OFFLINE', 'The server cannot be reached. Check that it is running, then try again.');
  }
  const data = await response.json().catch(() => undefined);
  if (!response.ok) {
    const e = data?.error;
    throw new ApiError(e?.code ?? 'UNKNOWN', e?.message ?? 'The server cannot be reached. Check that it is running, then try again.', e?.field);
  }
  return data as T;
}

export const getConfig = () => call<AppConfig>('/config');
/** `suggest` is the quick search used while typing. Without it, every address is searched. */
export const geocode = (text: string, suggest: boolean, signal: AbortSignal) =>
  call<{ results: GeocodeResult[] }>(`/geocode?q=${encodeURIComponent(text)}${suggest ? '&suggest=1' : ''}`, { signal }).then((r) => r.results);
export const getAirports = (codes: string[]) => call<AirportSpots>(`/airports?codes=${codes.join(',')}`);
/** The whole trip's cost and time on another day. */
export const checkDay = (request: TripRequest) => call<DayCheck>('/day-checks', { body: request });
/** What the flights cost on seven days. */
export const getWeek = (itineraryId: string, start?: string) => call<WeekPrices>(`/itineraries/${encodeURIComponent(itineraryId)}/week`, { body: { start } });
/** Cities on the way where the traveller could stay, with prices. */
export const getStopovers = (itineraryId: string) => call<Stopovers>(`/itineraries/${encodeURIComponent(itineraryId)}/stopovers`, { body: {} });
/** A trip for someone who starts elsewhere and meets the traveller on arrival. */
export const findJoiner = (itineraryId: string, origin: TripRequest['origin']) => call<Joiner>(`/itineraries/${encodeURIComponent(itineraryId)}/joiners`, { body: { origin } });
/** The first journey made another way, such as by train where the plan flies. */
export const getRivals = (itineraryId: string) => call<{ rivals: Rival[] }>(`/itineraries/${encodeURIComponent(itineraryId)}/rivals`, { body: {} }).then((r) => r.rivals);
/** Everywhere that a budget and a time allow. */
export const findReach = (body: { origin: TripRequest['origin']; budget: number; currency: string; departDate: string; departTime: string; arriveDate: string; arriveTime: string }) => call<Reach>('/reach', { body });
export const askAssistant = (body: { message: string; conversationId?: string; itineraryId?: string; bookingId?: string }) => call<AssistantAnswer>('/assistant', { body });
/** Deletes the trip from the server. */
export const deleteBooking = (id: string) => call<{ deleted: true }>(`/bookings/${encodeURIComponent(id)}`, { method: 'DELETE' });
/** Changes the card fee, or what the traveller adds to one flight. */
export const changeCosts = (itineraryId: string, change: { cardFeePercent: number } | { offerId: string; fee: number | null }) =>
  call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/costs`, { body: change });
export const enterDelay = (bookingId: string, change: { segmentId: string; leg: number; minutes: number | null; cancelled?: boolean }) =>
  call<Booking>(`/bookings/${encodeURIComponent(bookingId)}/delays`, { body: change });
/** Asks the live source how the flights are running. */
export const refreshStatus = (bookingId: string) => call<Booking>(`/bookings/${encodeURIComponent(bookingId)}/status`, { body: {} });
export const planTrip = (request: TripRequest) => call<Itinerary>('/itineraries', { body: request });
/** The flights that the first answer did not wait for. `settled` keeps the plan as it is and only makes the list longer. */
export const getMoreFlights = (itineraryId: string, settled: boolean) => call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/more`, { body: { settled } });
/** Changes a segment over to its alternative, such as a cab instead of transit. */
export const switchSegment = (itineraryId: string, segmentId: string) =>
  call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/switch`, { body: { segmentId } });
/** Changes a journey over to another of the flights offered. */
export const chooseFlight = (itineraryId: string, flightOptionId: string) =>
  call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/switch`, { body: { flightOptionId } });
/** One flight of the full list, with its price for more bags. */
export const getFlightDetails = (itineraryId: string, direction: Direction, offerId: string) =>
  call<FlightDetails>(`/itineraries/${encodeURIComponent(itineraryId)}/flight-details`, { body: { direction, offerId } });
/** Builds the journey around any flight of the full list. */
export const pickFlight = (itineraryId: string, direction: Direction, offerId: string, bags?: Bags) =>
  call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/pick`, { body: { direction, offerId, bags } });
/** Picks which of two known prices for a flight the total uses. */
export const changeFlight = (itineraryId: string, offerId: string, change: { site: string }) =>
  call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/flights/${encodeURIComponent(offerId)}`, { body: change });
export const checkAirlinePrices = (itineraryId: string) => call<Itinerary>(`/itineraries/${encodeURIComponent(itineraryId)}/airline-prices`, { body: {} });
export const startBooking = (body: { itineraryId: string; traveler?: Traveler; simulateFailureSegmentId?: string }) =>
  call<Booking>('/bookings', { body });
/** Pays with a test card and books every part as a simulation. `card` is the name of a test card, never a number. */
export const checkOut = (itineraryId: string, body: { name: string; card: TestCardId; total: Money }) =>
  call<Booking>(`/itineraries/${encodeURIComponent(itineraryId)}/checkout`, { body: { ...body, locale: navigator.language } });
/** Sends the checkout emails that did not go out. */
export const sendCheckoutEmails = (bookingId: string) => call<Booking>(`/bookings/${encodeURIComponent(bookingId)}/checkout-emails`, { body: { locale: navigator.language } });
export const getBooking = (id: string) => call<Booking>(`/bookings/${encodeURIComponent(id)}`);
/** Tells the app what happened on the other site. */
export const reportSegment = (bookingId: string, segmentId: string, report: StepReport) =>
  call<Booking>(`/bookings/${encodeURIComponent(bookingId)}/segments/${encodeURIComponent(segmentId)}`, { body: report });
/** Looks up a flight's price again before it is booked. */
export const checkPrice = (bookingId: string, segmentId: string) =>
  call<Booking>(`/bookings/${encodeURIComponent(bookingId)}/segments/${encodeURIComponent(segmentId)}/price`, { body: {} });
export const replan = (bookingId: string) => call<Itinerary>(`/bookings/${encodeURIComponent(bookingId)}/replan`, { body: {} });

export const getAccount = () => call<{ account: Account | null }>('/account').then((r) => r.account);
const accountCall = (path: string, body: unknown) => call<{ account: Account }>(`/account${path}`, { body }).then((r) => r.account);
export const signUp = (email: string, password: string) => accountCall('/sign-up', { email, password });
export const signIn = (email: string, password: string) => accountCall('/sign-in', { email, password });
export const signOut = () => call<unknown>('/account/sign-out', { body: {} });
/** Sends a code to the signed-in account's address. */
export const sendConfirmCode = () => call<unknown>('/account/confirm/send', { body: {} });
export const confirmEmail = (code: string) => accountCall('/confirm', { code });
export const sendResetCode = (email: string) => call<unknown>('/account/reset/send', { body: { email } });
export const resetPassword = (email: string, code: string, password: string) => accountCall('/reset', { email, code, password });
export const deleteAccount = (password: string) => call<unknown>('/account/delete', { body: { password } });
export const getTrips = () => call<{ trips: SavedTrip[] }>('/account/trips').then((r) => r.trips);
/** Saves a trip to the account. Then nobody else can open it. */
export const keepTrip = (bookingId: string) => call<Booking>('/account/trips', { body: { bookingId } });
export const getSearches = () => call<{ searches: SavedSearch[] }>('/account/searches').then((r) => r.searches);
/** One search, or all of them. */
export const deleteSearch = (id?: string) => call<unknown>(`/account/searches${id ? `/${encodeURIComponent(id)}` : ''}`, { method: 'DELETE' });
const watchCall = (path = '', options: { body?: unknown; method?: 'DELETE' } = {}) => call<{ watches: PriceWatch[] }>(`/account/watches${path}`, options).then((r) => r.watches);
/** Trips whose price is tracked. */
export const getWatches = () => watchCall();
export const trackPrice = (itineraryId: string) => watchCall('', { body: { itineraryId } });
export const stopTracking = (id: string) => watchCall(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
/** Looks up tracked prices that are a few hours old. */
export const checkWatches = () => watchCall('/check', { body: {} });
/** Emails the trip to the account's address. */
export const emailTicket = (bookingId: string) => call<{ sentTo: string }>(`/bookings/${encodeURIComponent(bookingId)}/email`, { body: { locale: navigator.language } }).then((r) => r.sentTo);
