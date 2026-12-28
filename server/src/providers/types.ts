/**
 * The contract between the app and the outside world. To plug in a real
 * service, implement one of these interfaces and register it in registry.ts.
 */
import type { Bags, Cabin, Money, Offer, Place, Travellers } from '../../../shared/types.ts';

export interface BookingRequest {
  offer: Offer;
  traveler: { name: string; email: string };
  /**
   * The same key is sent again on a retry. A provider must return the first
   * booking instead of making a second one.
   */
  idempotencyKey: string;
}

export interface BookingConfirmation {
  confirmationId: string;
  /** What the provider will charge. The agent refuses it if it is above the quote. */
  fare: Money;
}

/** Enough to cancel even when a timeout meant no confirmation ID ever arrived. */
export interface CancelRequest {
  confirmationId?: string;
  idempotencyKey: string;
}

export interface Bookable {
  readonly name: string;
  book(request: BookingRequest): Promise<BookingConfirmation>;
  /**
   * Must succeed when there is nothing to cancel, so it is safe to repeat. It
   * must also stop a slow book() call with the same key from going through later.
   */
  cancel(request: CancelRequest): Promise<void>;
}

export interface Coverage {
  available: boolean;
  /** Shown to the traveller when available is false, e.g. "no transit service near here". */
  reason?: string;
  /** Extra waiting because ordinary service is closed at the time asked for. `reason` then says so. */
  waitMin?: number;
}

/** Give departAfter for the next service, or arriveBy for the latest one that is in time. */
export interface TimeWindow {
  departAfter: string;
  arriveBy?: string;
}

/** Cab and transit travel address to address, so they share a query. */
export interface GroundQuery extends TimeWindow {
  from: Place;
  to: Place;
  /** Estimated distance by road, already allowing for bridges and tunnels. */
  roadKm: number;
}

export interface CabProvider extends Bookable {
  coverage(query: GroundQuery): Promise<Coverage>;
  /** Best first. An empty list means nothing fits the time window. */
  search(query: GroundQuery): Promise<Offer[]>;
}

export interface TransitProvider extends Bookable {
  coverage(query: GroundQuery): Promise<Coverage>;
  search(query: GroundQuery): Promise<Offer[]>;
}

/** Trains and flights run between hubs. The planner adds the legs at each end. */
export interface TrainProvider extends Bookable {
  /** The station pair to use between two addresses, or undefined when no line links them. */
  findRoute(from: Place, to: Place, searchKm: number): Promise<{ from: Place; to: Place } | undefined>;
  search(query: { from: Place; to: Place; departAfter: string }): Promise<Offer[]>;
}

export interface WeekQuery {
  pairs: { from: Place; to: Place }[];
  /** Local dates as YYYY-MM-DD, one after the other. */
  dates: string[];
  /** Earliest departure, in minutes after midnight at the airport. */
  notBefore: number;
  bags?: Bags;
  travellers?: Travellers;
  cabin?: Cabin;
  /** See SearchEffort. */
  background?: boolean;
}

export interface SearchEffort {
  /** "few" asks for the best and the cheapest flights only. "first" also stops soon after one of those is in. Without it, everything is looked for. */
  effort?: 'first' | 'few';
  /** Nobody is waiting for the answer, so other searches go first. */
  background?: boolean;
}

export interface FlightProvider extends Bookable {
  readonly name: string;
  /** True when search returns prices that are on sale. */
  readonly live: boolean;
  /** True when a search can bring some flights quickly and the rest later. See SearchEffort. */
  readonly searchesInParts?: boolean;
  /**
   * One call covers every pair of airports worth comparing, so a paid API is
   * asked once per trip. Offers must use the Place objects from the pairs. A
   * source that can price `bags` adds them to the fare and says so in `Offer.bags`.
   * Fares are for all the `travellers` together. `fresh` skips any remembered answer.
   */
  search(query: { pairs: { from: Place; to: Place }[]; departAfter: string; bags?: Bags; travellers?: Travellers; cabin?: Cabin; fresh?: boolean } & SearchEffort): Promise<Offer[]>;
  /** One known flight with other bags in its price. Undefined when the source does not list it with them. */
  priceWithBags?(flight: Offer, bags: Bags, travellers?: Travellers): Promise<Offer | undefined>;
  /** The lowest fare on each day. Null for a day without flights, and a day is left out when it could not be checked. */
  lowestByDay?(query: WeekQuery): Promise<Record<string, Money | null>>;
  /** The same, with the flight itself. */
  cheapestByDay?(query: WeekQuery): Promise<Record<string, Offer | null>>;
}

export interface RateTable {
  /** Units of each currency per 1 US dollar. */
  rates: Record<string, number>;
  /** Where the rates came from and their date, shown to the traveller. */
  note: string;
  link?: string;
}

export interface ExchangeRates {
  rates(): Promise<RateTable>;
}

export interface Providers {
  cab: CabProvider;
  transit: TransitProvider;
  train: TrainProvider;
  flight: FlightProvider;
  exchangeRates: ExchangeRates;
}

/**
 * Throw this from book() or cancel() so the agent knows whether a retry can
 * help. Use TIMEOUT when the booking may have gone through, and the agent will
 * cancel it to be safe. Any other code means nothing was booked.
 */
export class ProviderError extends Error {
  constructor(
    readonly code: 'SOLD_OUT' | 'OFFER_EXPIRED' | 'REJECTED' | 'UNAVAILABLE' | 'TIMEOUT',
    message: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  get retryable(): boolean {
    return this.code === 'UNAVAILABLE' || this.code === 'TIMEOUT';
  }
}
