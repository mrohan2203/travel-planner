/** Types shared by the API and the web app. All instants are ISO 8601 strings in UTC. */

export type Mode = 'walk' | 'cab' | 'transit' | 'train' | 'flight';
export type TripType = 'one-way' | 'round-trip' | 'multi-city';
export type Cabin = 'economy' | 'premium' | 'business' | 'first';
/** Which part of the trip a journey is. In a multi-city trip the first is the outbound one, and the rest are leg-2, leg-3 and so on. */
export type Direction = 'outbound' | 'return' | `leg-${number}`;

/** An integer number of the currency's smallest unit, so sums never drift. */
export interface Money {
  amountMinor: number;
  currency: string;
}

export interface Place {
  label: string;
  lat: number;
  lon: number;
  countryCode: string;
  /** IANA zone. Every departure and arrival is displayed in the local time of its place. */
  timeZone: string;
  /** A city is a bare city name. Its trips start and end at the airport or station, with no ride there. */
  kind: 'address' | 'city' | 'airport' | 'station';
  /** IATA code for airports, short code for stations. */
  code?: string;
}

export interface GeocodeResult {
  label: string;
  detail: string;
  lat: number;
  lon: number;
  countryCode?: string;
  /** True for a whole city or town, not an address in it. */
  city?: boolean;
}

/** How far a price can be trusted. The app shows this beside every fare. */
export interface Quote {
  /**
   * live:     a price on sale, from a live source.
   * tariff:   worked out from a published taxi, transit or rail fare.
   * estimate: a model of typical prices.
   * entered:  typed in by the traveller, from the seller's own page.
   */
  kind: 'live' | 'tariff' | 'estimate' | 'entered';
  note: string;
  /** True when a live price was asked for and the source failed, so asking again may help. */
  liveFailed?: true;
}

export interface Timing {
  /**
   * live:     from a live source.
   * recorded: when this flight usually left, from aircraft tracks.
   * assumed:  a guess, because no timetable is known.
   */
  kind: 'live' | 'recorded' | 'assumed';
  note: string;
}

/** One flight number, from one airport to the next. */
export interface FlightLeg {
  airline: string;
  /** Such as "BA 178". Missing when no source gives it. */
  number?: string;
  /** Set when another airline probably flies this one, which happens when airlines sell each other's seats. */
  flownBy?: string;
  /**
   * listed: named by the source that sells the flight.
   * usual:  the type that mostly flew it in the same season of 2026. Two names mean either.
   */
  aircraft?: { names: string[]; basis: 'listed' | 'usual' };
  from: { code: string; name: string };
  to: { code: string; name: string };
  /** Clock times at each airport, such as "2027-01-01T08:40". */
  departLocal: string;
  arriveLocal: string;
  durationMin: number;
  /** Time on the ground before the next flight. */
  layoverMin?: number;
}

/** A short labelled detail, such as "Cabin: Economy". */
export interface Fact {
  label: string;
  value: string;
}

export interface Bags {
  cabin: number;
  checked: number;
}

export interface Travellers {
  /** 12 or older. */
  adults: number;
  /** From 2 to 11. */
  children: number;
  /** Under 2, on an adult's lap. */
  infants: number;
}

/** A cost on top of a fare, in the display currency. */
export interface Fee {
  /** card: worked out from the traveller's card fee. entered: seats, bags or anything else the traveller typed in. */
  kind: 'card' | 'entered';
  amount: Money;
}

export interface TransitHours {
  first: string;
  last: string;
  /** True for a usual guess, where the city's own hours are not known. */
  assumed: boolean;
}

/** What to know about one change of plane. */
export interface StopCheck {
  airport: string;
  code: string;
  country: string;
  minutes: number;
  /** The wait covers most of the night at the airport. */
  overnight: boolean;
  /** The two flights may need a ticket each. */
  separateTickets: boolean;
  /** What passport control can mean here, and the official page to check. Missing where the trip crosses no border. */
  border?: BorderNote;
  /** Time left to see the city between the two flights. Missing when there is too little, or it is night. */
  city?: { name: string; minutes: number };
}

/** What one set of rules makes an airline do when a flight is late or cancelled. */
export interface PassengerRight {
  law: 'EU' | 'UK' | 'Canada' | 'US';
  /** What it pays each traveller, from each lateness on arrival. Empty when it sets no payment. */
  pays: { lateMin: number; amount: Money }[];
  /** How late counts as a reason to have the ticket refunded, where the rules say so. */
  refundAfterMin?: number;
  /** When it applies, in words. */
  text: string;
  link: { url: string; label: string };
  /** The flight numbers covered, when it is not all of them. */
  onlyFor?: string[];
}

export interface BorderNote {
  text: string;
  link: { url: string; label: string };
}

/** One bookable option returned by a provider's search. */
export interface Offer {
  offerId: string;
  provider: string;
  mode: Mode;
  /** Identifies this exact departure or operator, so a re-plan can avoid it. */
  serviceKey: string;
  serviceName: string;
  from: Place;
  to: Place;
  departAt: string;
  arriveAt: string;
  distanceKm: number;
  fare: Money;
  quote: Quote;
  /** How sure the times are, for flights and trains. */
  timing?: Timing;
  /** Where the traveller can see this price for themselves. */
  link?: { url: string; label: string };
  /** Each flight in order, when the mode is flight. */
  flights?: FlightLeg[];
  /**
   * True when the source sells every flight on one ticket. False when it was asked for such trips and this was
   * not among them. Missing when nobody asked, so the app goes by which airlines usually sell each other's flights.
   */
  oneTicket?: boolean;
  /** Missing on bookings saved by older versions. */
  facts?: Fact[];
  /** Bags in the fare for each traveller with a seat. Missing when the source does not say. */
  bags?: Bags;
  /** The cabin that was asked for. Missing means economy. */
  cabin?: Cabin;
  /** The bags that this price was asked with, for each traveller with a seat, when they are not the ones in the trip request. */
  bagsAsked?: Bags;
  /** What each site charges for this flight, once compared. The one it was found with comes first, then the airline. */
  sellers?: SellerPrice[];
  /** The site the traveller chose to book on. */
  soldBy?: string;
  /** Why there is no airline price, when one was looked for. */
  airlineCheck?: string;
}

export interface SellerPrice {
  site: string;
  fare: Money;
  fareInDisplayCurrency: Money;
  quote: Quote;
  /** Fare type and bags, as the seller words them. */
  includes?: string;
}

export interface Decision {
  ruleId: string;
  reason: string;
  /** The reason in a few words, when the usual choice was not possible. */
  note?: string;
}

/** An offer with the figures the app shows beside it. */
export interface PricedOffer extends Offer {
  durationMin: number;
  /** The fare converted to the itinerary's display currency. */
  fareInDisplayCurrency: Money;
  /** On top of the fare. */
  fees?: Fee[];
  /** True when the traveller's bags are not in the fare. */
  bagsMissing?: boolean;
  /** Each change of plane. */
  stops?: StopCheck[];
  /** Entering the country at the end of an international flight. */
  entry?: BorderNote;
  /** First and last departures of ordinary transit where a flight lands, local time. */
  transitHours?: TransitHours;
  /** What the airline owes for a delay or cancellation, for flights. Missing on trips saved by older versions. */
  rights?: PassengerRight[];
  /** Which mode rule chose this segment, in words. */
  decision: Decision;
}

export interface Segment extends PricedOffer {
  id: string;
  /** The other way to make this hop: a cab where the rules picked transit, or transit where they picked a cab. */
  alternative?: PricedOffer;
  /** True when the traveller swapped the rules' choice for the alternative. */
  switched?: boolean;
  /** What fills the time between the previous segment's arrival and this departure. */
  before?: { minutes: number; label: string };
}

export type FlightLabel = 'cheapest' | 'fastest' | 'fewest-stops' | 'one-airline' | 'good-balance' | 'leaves-earlier' | 'leaves-later' | 'your-pick';

/** One of all the flights found for a journey. Picking it builds the journey around it. */
export interface ListedFlight extends Offer {
  durationMin: number;
  fareInDisplayCurrency: Money;
}

/** One flight with everything there is to know before picking it, and what it costs with more bags. */
export interface FlightDetails {
  flight: PricedOffer;
  /** The cheapest first. The first one is the price in the list. */
  fares: BagFare[];
  /** True when some prices with more bags could not be looked up. */
  incomplete?: true;
}

export interface BagFare {
  /** What is asked for, for each traveller with a seat. */
  asked: Bags;
  /** What the price then includes. Missing when the source does not say. */
  bags?: Bags;
  price: Money;
  quote: Quote;
}

/** One of the flights to choose from, with the whole journey built around it. */
export interface FlightOption {
  id: string;
  /** Why it is offered. */
  labels: FlightLabel[];
  /** The journey as first planned with this flight. Another airport can mean other cabs or transit. */
  segments: Segment[];
  backup?: BackupFlight;
}

/** The next flight that still gets there, for a traveller who misses the planned one. */
export interface BackupFlight {
  serviceName: string;
  from: Place;
  departAt: string;
  /** At the end of the journey, after the ride from the airport. */
  arriveAt: string;
  fareInDisplayCurrency: Money;
  quote: Quote;
}

/** How late one step can run before the next one is lost. */
export interface LateCheck {
  kind: 'reach-hub' | 'change' | 'deadline';
  label: string;
  /** Minutes that can go wrong. Below zero, the plan already allows less than usual. */
  spareMin: number;
  tight: boolean;
}

export interface Journey {
  direction: Direction;
  from: Place;
  to: Place;
  departAt: string;
  arriveAt: string;
  durationMin: number;
  totalFare: Money;
  segments: Segment[];
  /** Two or three flights, when there is more than one worth offering. */
  flightOptions?: FlightOption[];
  /** The option in use. */
  flightOptionId?: string;
  /** Every flight found, the best overall first. Left out of bookings. */
  flightList?: ListedFlight[];
  /** When the traveller has to be at the end of the journey. */
  arriveBy?: string;
  /** Missing on bookings saved by older versions. */
  lateChecks?: LateCheck[];
  backup?: BackupFlight;
  notices: string[];
}

export interface TripPoint {
  label: string;
  lat: number;
  lon: number;
  countryCode?: string;
  city?: boolean;
}

export interface TripLeg {
  origin: TripPoint;
  destination: TripPoint;
  departDate: string;
}

export interface TripRequest {
  origin: TripPoint;
  destination: TripPoint;
  tripType: TripType;
  /** The day to leave, or the day to be there when `arriveBy` is set. */
  departDate: string;
  returnDate?: string;
  /** The rest of a multi-city trip, after the first journey. */
  more?: TripLeg[];
  /** Missing means economy. */
  cabin?: Cabin;
  /** Earliest local time to leave, HH:mm. `00:00` means any flight of that day. Applies to each direction, but not to an outbound journey with `arriveBy`. */
  earliestTime: string;
  /** Latest time to be at the destination on `departDate`, HH:mm in its local time. */
  arriveBy?: string;
  /** What an hour of the traveller's time is worth, in US dollars. */
  hourValueUsd?: number;
  /** Everyone travelling. All prices are for the whole party. Missing means one adult. */
  travellers?: Travellers;
  /** Bags for each traveller with a seat to include in flight prices, besides a small bag under the seat. */
  bags?: Bags;
  /** What the traveller's card adds to a payment in another currency than `currency`. */
  cardFeePercent?: number;
  currency: string;
}

/** Something the traveller booked on another site for an earlier plan. */
export interface HeldBooking {
  segment: Segment;
  /** What the traveller paid for it, if they said. */
  paid?: Money;
  reference?: string;
  /** Where to cancel it. */
  site?: string;
  cancelled?: boolean;
}

export interface Itinerary {
  id: string;
  createdAt: string;
  expiresAt: string;
  request: TripRequest;
  journeys: Journey[];
  totalFare: Money;
  /** Units of each currency per 1 USD, frozen when the itinerary was priced. */
  rates: Record<string, number>;
  ratesNote: string;
  ratesLink?: string;
  /** The booking that this plan was made to replace. */
  replaces?: string;
  /** Services left out because an earlier booking attempt failed on them. */
  avoidedServices: string[];
  /** Booked for the plan this one replaces. Booking this plan carries on from the ones it still uses. */
  held?: HeldBooking[];
  /** True when the flights can be priced on other days. Sent to the web app only. */
  weekPrices?: true;
  /** True while these are only the first flights found. Asking for the rest brings a longer list. */
  moreToCome?: true;
  /** True when the traveller can look for a stay on the way. Sent to the web app only. */
  stopovers?: true;
}

export type SegmentBookingStatus =
  | 'pending'
  | 'booking'
  | 'confirmed'
  | 'not_required'
  | 'failed'
  | 'skipped'
  | 'cancelling'
  | 'cancelled'
  | 'cancel_failed'
  /** The rest are for bookings made on other sites, and come from the traveller. */
  | 'to_book'
  | 'marked_booked'
  | 'to_cancel';

/** A page on another site where a segment can be booked. */
export interface BookingLink {
  site: string;
  url: string;
  /** Opens the site's app, for phones. */
  appUrl?: string;
  /** What the page has filled in, and what is left to do. */
  opens: string;
  /** False for a page that only shows the route. */
  sellsTickets?: boolean;
  /** True for the airline's own site. */
  airline?: true;
}

/** What the traveller says happened on the other site. */
export interface SegmentReport {
  outcome: 'booked' | 'unavailable' | 'cancelled' | 'undo';
  reference?: string;
  /** What the other site charged, for everyone and with any extras. */
  paid?: Money;
}

/** What a new look at the price of a flight found, just before booking it. */
export interface PriceCheck {
  at: string;
  /** missing: the source did not list the flight this time. failed: the source did not answer. */
  result: 'same' | 'changed' | 'missing' | 'failed';
  /** The price before it changed. */
  was?: Money;
}

export interface SegmentBooking {
  segmentId: string;
  status: SegmentBookingStatus;
  provider: string;
  confirmationId?: string;
  /** The fare the provider actually confirmed, or what the traveller paid if they said. */
  fare?: Money;
  /** Set when the traveller typed in what they paid. It includes any fees. */
  paid?: Money;
  /** The last time the flight's price was looked up again. */
  priceCheck?: PriceCheck;
  fareInDisplayCurrency?: Money;
  attempts: number;
  links?: BookingLink[];
  error?: { code: string; message: string };
}

export type BookingStatus =
  | 'in_progress'
  | 'confirmed'
  /** A segment failed and every other booked segment was cancelled. Nothing is owed. */
  | 'rolled_back'
  /** A segment failed and at least one cancellation also failed. Someone must follow up. */
  | 'needs_attention'
  /** The traveller is booking on other sites. */
  | 'awaiting_traveler'
  /** The traveller says every segment is booked. */
  | 'marked_booked';

/** The pretend payment for a trip booked in the simulated checkout. No money moves. */
export interface TestPayment {
  id: string;
  at: string;
  amount: Money;
  /** Such as "Visa test card ending 4242". */
  card: string;
  /** voided: a part of the trip could not be booked, so nothing is owed. */
  status: 'paid' | 'voided';
}

/** One of the emails that follow a simulated checkout. */
export interface TripEmail {
  kind: 'payment' | 'ticket' | 'segment';
  /** The part of the trip it is about. */
  segmentId?: string;
  subject: string;
  /** Missing until it has gone out. */
  sentAt?: string;
}

export interface Booking {
  id: string;
  itineraryId: string;
  createdAt: string;
  /** links: the traveller books on other sites. Missing or simulate: the booking agent did it. */
  mode?: 'links' | 'simulate';
  status: BookingStatus;
  /** Missing when booking happens on other sites, which ask for it themselves. */
  traveler?: Traveler;
  itinerary: Itinerary;
  segments: SegmentBooking[];
  /** Sum of the segments that are booked right now, in the display currency. */
  totalFare: Money;
  /** The same sum, in the currencies the providers actually charge. */
  chargedByCurrency: Money[];
  failure?: { segmentId: string; message: string };
  /** True once it is saved to an account. Then only that account can open it. */
  inAccount?: true;
  /** Set when the trip went through the simulated checkout. */
  payment?: TestPayment;
  /** The emails about it, in the order they are sent. */
  emails?: TripEmail[];
  /** Booked for an earlier plan and not used in this one, so the traveller may need to cancel them. */
  leftovers?: HeldBooking[];
  /** How each flight or train is running, by `delayKey`. */
  running?: Record<string, RunningStatus>;
}

/** How one flight or train is running on the day. */
export interface RunningStatus {
  /** Minutes behind the plan. Below zero is early. */
  departLate: number;
  arriveLate: number;
  cancelled?: boolean;
  source: 'entered' | 'live';
  /** Such as "Boarding". */
  status?: string;
  departTerminal?: string;
  gate?: string;
  arriveTerminal?: string;
  belt?: string;
  checkedAt: string;
}

/** The whole trip on another day, as cost and time for each flight on offer. */
export interface DayCheck {
  departDate: string;
  returnDate?: string;
  journeys: DayChoice[][];
}

export interface DayChoice {
  minutes: number;
  cost: Money;
  /** False when the flight's price is an estimate. */
  live: boolean;
}

/** What the flights cost on each of seven days, for everyone travelling. */
export interface WeekPrices {
  days: WeekDay[];
  checkedAt: string;
  source: string;
}

export interface WeekDay {
  departDate: string;
  returnDate?: string;
  /** Missing when the day could not be checked. Null when no flight was found. */
  price?: Money | null;
}

/** A city on the way where the traveller could stay a few nights, by buying the flights in two parts. */
export interface Stopover {
  city: string;
  country: string;
  /** The airport, as a place to plan a trip to or from. */
  hub: Place;
  first: StopoverFlight;
  stays: { nights: number; onward: StopoverFlight; total: Money }[];
  entry?: BorderNote;
}

export interface StopoverFlight {
  serviceName: string;
  from: Place;
  to: Place;
  departAt: string;
  arriveAt: string;
  fare: Money;
  link?: { url: string; label: string };
}

export interface Stopovers {
  /** What the flight on screen costs, to compare with. Missing when its price is not live. */
  now?: Money;
  /** Only the places with a live price. */
  stops: Stopover[];
  /** Cities that could not be checked. */
  unchecked: string[];
  source: string;
}

/** Someone who starts elsewhere and meets the traveller where their last flight lands. */
export interface Joiner {
  from: string;
  /** The place and time to meet: when the traveller on screen is through the airport. */
  meetAt: string;
  meetPlace: Place;
  leavesAt: string;
  leavesFrom: Place;
  /** The last train or flight, or the ride when there is neither. */
  serviceName: string;
  readyAt: string;
  /** Door to meeting place, for one adult. */
  cost: Money;
  live: boolean;
  link?: { url: string; label: string };
}

export interface Traveler {
  name: string;
  email: string;
}

export interface AppConfig {
  currencies: string[];
  geocoder: { name: string; attribution: string };
  mockProviders: boolean;
  /** Name of the live flight source, or null when fares are estimates. */
  liveFlights: string | null;
  /** True when the airline's own prices can be looked up. */
  airlinePrices: boolean;
  bookingMode: 'links' | 'simulate';
  /** True when a trip can go through the simulated checkout, which needs an account and email. */
  checkout: boolean;
  failureSimulation: boolean;
  /** Name of the source of live flight status, or null when the traveller enters delays. */
  flightStatus: string | null;
  /** True when the helper can answer typed questions. */
  assistant: boolean;
  /** Days that a finished trip is kept, or null when it stays until someone deletes it. */
  retentionDays: number | null;
  /** True when travellers can sign in. */
  accounts: boolean;
  /**
   * smtp:   emails go out.
   * outbox: they are only saved as files beside the app, because no mail server is set up.
   * null:   neither, so nothing that needs an email is offered.
   */
  email: 'smtp' | 'outbox' | null;
  /** True when tracked prices are looked up every day, not only when their owner opens the list. */
  dailyPrices: boolean;
}

export interface Account {
  email: string;
  /** True once a code sent to that address was typed in. Tickets go to confirmed addresses only. */
  confirmed: boolean;
}

/** A trip in an account's list. */
export interface SavedTrip {
  id: string;
  from: string;
  to: string;
  tripType: TripType;
  /** The start of the trip and its time zone, then the end. */
  departAt: string;
  timeZone: string;
  endsAt: string;
  /** How many of the parts that need a booking have one. */
  booked: number;
  parts: number;
  /** One part turned out not to be available. */
  failed: boolean;
  /** True for a trip from the simulated checkout, which holds no real bookings. */
  test?: true;
  total: Money;
}

export interface SavedSearch {
  id: string;
  request: TripRequest;
  /** When it was last planned, and what the trip cost then. */
  searchedAt: string;
  total: Money;
}

/** A trip whose lowest flight price is looked up again every day. */
export interface PriceWatch {
  id: string;
  request: TripRequest;
  /** The lowest live price of the flights when the watch began, and now. */
  first: Money;
  now: Money;
  checkedAt: string;
}

/** What the helper answers. A trip comes with it when the answer changed the trip. */
export interface AssistantAnswer {
  conversationId: string;
  reply: string;
  itinerary?: Itinerary;
  booking?: Booking;
}

/** A place that can be reached within a budget and a time. All of it is estimated. */
export interface Reached {
  city: string;
  country: string;
  /** The airport or station to plan the trip to. */
  hub: { label: string; lat: number; lon: number; countryCode: string; code?: string };
  mode: 'flight' | 'train';
  /** Where to change planes. */
  via?: string;
  /** Out of the airport or station, on a UTC clock. */
  arriveAt: string;
  timeZone: string;
  /** Door to there. */
  minutes: number;
  cost: Money;
  /** False when no timetable is known for one of the flights. */
  usualTimes: boolean;
}

export interface Reach {
  from: { label: string; lat: number; lon: number };
  departAt: string;
  /** The soonest first. */
  places: Reached[];
  /** Where the ride from the door goes. */
  hubs: string[];
}

/** The same journey made another way, to compare. */
export interface Rival {
  name: string;
  segments: Segment[];
}
