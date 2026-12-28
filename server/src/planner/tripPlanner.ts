/** Validates a trip request and assembles the full itinerary, one journey per direction. */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { ANY_TIME, askedDay, legDirection, legsOf, MAX_LEGS } from '../../../shared/trip.ts';
import { ONE_ADULT } from '../../../shared/party.ts';
import type { BagFare, Bags, Direction, FlightDetails, FlightOption, Itinerary, Joiner, Journey, ListedFlight, Money, Offer, Place, Reach, Rival, Segment, Stopovers, TripRequest, WeekPrices } from '../../../shared/types.ts';
import { airportAt, airportPlace, nearestCity, timeZoneAt } from '../data/world.ts';
import type { Providers, SearchEffort } from '../providers/types.ts';
import type { ModeThresholds, TimingBuffers } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';
import { convert, sum } from '../util/money.ts';
import { addMinutes, atLocal, iso, localDate, MINUTE, ms, roundUp } from '../util/time.ts';
import { PlanError } from './errors.ts';
import { buildJourney, chooseFlight, longDate, priceOffer, repeatSwitches, startDate, withFlight, withJourneys, withPick } from './journeys.ts';
import { joinerRequest, toJoiner } from './joiner.ts';
import { LegPlanner, type StartWindow } from './legs.ts';
import { reach } from './reach.ts';
import { rivals } from './rivals.ts';
import { canStopOver, stopovers } from './stopovers.ts';
import { canCompareWeek, weekPrices } from './weekPrices.ts';
import { providersFor } from './party.ts';

const MAX_DAYS_AHEAD = 330;
const ITINERARY_LIFETIME_MIN = 30;
/** How long before midnight someone may set out for an early flight of the day they chose. */
const EARLY_START_MIN = 12 * 60;
/** When a trip by road or rail starts if no time was asked for. */
const MORNING = '08:00';

export class TripPlanner {
  private readonly providers: Providers;
  private readonly thresholds: ModeThresholds;
  private readonly buffers: TimingBuffers;
  private readonly now: () => number;

  constructor(providers: Providers, thresholds: ModeThresholds, buffers: TimingBuffers, now: () => number = Date.now) {
    this.providers = providers;
    this.thresholds = thresholds;
    this.buffers = buffers;
    this.now = now;
  }

  async plan(request: TripRequest, avoidedServices: string[] = [], { backups = true, effort, background, known }: PlanOptions = {}): Promise<Itinerary> {
    const origin = toPlace(request.origin);
    const destination = toPlace(request.destination);
    this.validate(request, origin, destination);

    const { rates, note: ratesNote, link: ratesLink } = await this.providers.exchangeRates.rates();
    const legs = this.legPlanner(request, rates, { avoid: new Set(avoidedServices), backups, known, ...(effort ? { effort } : {}), ...(background ? { background } : {}) });

    const soonest = roundUp(this.now() + this.buffers.sameDayNoticeMin * MINUTE, 5);
    const arriveBy = request.arriveBy && atLocal(request.departDate, request.arriveBy, destination.timeZone);
    if (arriveBy && ms(arriveBy) <= soonest) {
      throw new PlanError('INVALID_DATE', 'That arrival time is too soon to reach. Choose a later one.', 'departDate');
    }
    const others = request.tripType === 'multi-city' ? this.laterLegs(legs, request, rates) : undefined;
    // The way back takes as long to look up as the way there, so it does not wait for it.
    const asPlanned = request.tripType === 'round-trip' && request.returnDate! >= request.departDate ? startOn(request, request.returnDate!, destination) : undefined;
    const early = asPlanned && this.journey(legs, 'return', destination, origin, asPlanned, request, rates).catch((error: Error) => error);
    let outbound = await this.journey(legs, 'outbound', origin, destination, arriveBy ? { departAfter: iso(soonest), arriveBy } : startOn(request, request.departDate, origin, soonest), request, rates);
    const journeys = [outbound];

    if (request.tripType === 'round-trip') {
      const arrivalOf = (arriveAt: string) => localDate(arriveAt, destination.timeZone);
      // Another of the flights may still arrive in time.
      const inTime = outbound.flightOptions?.find((o) => arrivalOf(o.segments.at(-1)!.arriveAt) <= request.returnDate!);
      if (arrivalOf(outbound.arriveAt) > request.returnDate! && inTime) outbound = withFlight(outbound, inTime, startDate(request, 'outbound'));
      const arrivalDate = arrivalOf(outbound.arriveAt);
      if (arrivalDate > request.returnDate!) {
        throw new PlanError(
          'RETURN_TOO_EARLY',
          `You would arrive on ${longDate(arrivalDate)}, local time, which is after your return date. Choose a return on or after that day.`,
          'returnDate',
        );
      }
      const start = this.startAfter(request, 'return', destination, outbound);
      // Landing late the evening before leaves every flight of the day in reach, just not the earliest ride to the airport.
      const planned = early && ms(start.flightFrom ?? start.departAfter) === ms(asPlanned!.flightFrom ?? asPlanned!.departAfter) ? await early : undefined;
      const back = planned && (planned instanceof Error || ms(planned.departAt) >= ms(start.departAfter)) ? planned
        : await this.journey(legs, 'return', destination, origin, start, request, rates);
      if (back instanceof Error) throw back;
      journeys.splice(0, 1, outbound, back);
    }
    if (others) {
      for (const { direction, from, to, plan } of others) {
        const start = this.startAfter(request, direction, from, journeys.at(-1)!);
        const planned = await plan;
        if (planned instanceof Error) throw planned;
        // It was planned from the morning of its day, and the traveller can still be on the way there then.
        journeys.push(ms(planned.departAt) >= ms(start.departAfter) ? planned : await this.journey(legs, direction, from, to, start, request, rates));
      }
    }

    const createdAt = iso(this.now());
    return {
      id: randomUUID(),
      createdAt,
      expiresAt: addMinutes(createdAt, ITINERARY_LIFETIME_MIN),
      request,
      journeys: this.fitTogether(journeys),
      totalFare: sum(journeys.map((j) => j.totalFare), request.currency),
      rates,
      ratesNote,
      ratesLink,
      avoidedServices,
      ...(effort === 'first' && this.providers.flight.searchesInParts && journeys.some((j) => j.flightList) ? { moreToCome: true } : {}),
    };
  }

  /** The same plan from every flight there is, after one made from the first few. What was found then stays on offer. */
  async withAllFlights(itinerary: Itinerary): Promise<Itinerary> {
    const known = itinerary.journeys.flatMap((j) => j.flightList ?? []).filter((f) => f.quote.kind === 'live').map(offerOf);
    const { id, createdAt, expiresAt } = itinerary;
    return { ...await this.plan(itinerary.request, itinerary.avoidedServices, { background: true, known }), id, createdAt, expiresAt };
  }

  private legPlanner(request: TripRequest, rates: Record<string, number>, more: { avoid?: ReadonlySet<string>; backups?: boolean; only?: string; flights?: Offer[]; known?: Offer[] } & SearchEffort = {}): LegPlanner {
    const { flights, known, avoid = new Set<string>(), ...rest } = more;
    const providers = providersFor(this.providers, request.travellers);
    const search: Providers['flight']['search'] | undefined = flights ? async () => flights
      : known?.length ? async (query) => withKnown(await providers.flight.search(query), known, query) : undefined;
    return new LegPlanner({
      // Flights that were found before are not searched for again.
      providers: search ? { ...providers, flight: Object.assign(Object.create(providers.flight) as Providers['flight'], { search }) } : providers,
      travellers: request.travellers, cabin: request.cabin, bags: request.bags, usdPerHour: request.hourValueUsd,
      thresholds: this.thresholds, buffers: this.buffers, rates, avoid, ...rest,
    });
  }

  /** The earliest that a journey can start: on its day, and with some time after the one before it. */
  private startAfter(request: TripRequest, direction: Direction, from: Place, before: Journey): StartWindow {
    return startOn(request, askedDay(request, direction), from, roundUp(ms(before.arriveAt) + this.buffers.minimumStayMin * MINUTE, 5));
  }

  /** The journeys of a multi-city trip after the first, all looked up at once because each one takes a while. */
  private laterLegs(legs: LegPlanner, request: TripRequest, rates: Record<string, number>): { direction: Direction; from: Place; to: Place; plan: Promise<Journey | Error> }[] {
    return legsOf(request).slice(1).map((leg, i) => {
      const [direction, from, to] = [legDirection(i + 1), toPlace(leg.origin), toPlace(leg.destination)];
      // A failure waits its turn, so that the first problem of the trip is the one reported.
      const plan = this.journey(legs, direction, from, to, startOn(request, leg.departDate, from), request, rates).catch((error: Error) => error);
      return { direction, from, to, plan };
    });
  }

  /** Leaves out the flights on offer, and the other ways to make a hop, that do not leave enough time between two journeys. Any two choices then fit. */
  private fitTogether(journeys: Journey[]): Journey[] {
    const stay = this.buffers.minimumStayMin * MINUTE;
    const fitted = [...journeys];
    for (let i = 1; i < fitted.length; i++) {
      const next = withFlightsAfter(fitted[i]!, ms(fitted[i - 1]!.arriveAt) + stay);
      // The other way to make the first hop can leave earlier.
      const starts = ({ segments: [first] }: { segments: Segment[] }) => [first!, first!.alternative ?? first!].map((s) => ms(s.departAt));
      fitted[i - 1] = withFlightsBefore(fitted[i - 1]!, Math.min(...[next, ...(next.flightOptions ?? [])].flatMap(starts)) - stay);
      fitted[i] = next;
    }
    return fitted;
  }

  /**
   * Changes a journey over to any of the flights that were found for it, with
   * the rides to and from it planned again. `bags` prices the flight with other
   * bags. Undefined when the flight is not in the list.
   */
  async pickFlight(itinerary: Itinerary, direction: Direction, offerId: string, bags?: Bags): Promise<Itinerary | undefined> {
    const { request, journeys } = itinerary;
    const index = journeys.findIndex((j) => j.direction === direction);
    const journey = journeys[index];
    const listed = journey?.flightList?.find((f) => f.offerId === offerId);
    if (!journey || !listed) return undefined;
    const wanted = bags && !sameBags(bags, request.bags) ? bags : undefined;
    const ready = journey.flightOptions?.find((o) => o.segments.some((s) => s.offerId === offerId && sameBags(s.bagsAsked, wanted)));
    let picked: Journey;
    if (ready && ms(ready.segments[0]!.departAt) >= this.soonestFor(itinerary, index)) {
      picked = chooseFlight(itinerary, ready.id)!.journeys[index]!;
    } else {
      let offer: Offer = offerOf(listed);
      if (wanted) {
        const priced = await this.providers.flight.priceWithBags?.(offer, wanted, request.travellers);
        if (!priced) throw new PlanError('FLIGHT_GONE', 'That flight is not on sale with those bags right now. Pick another choice.');
        offer = { ...priced, ...(offer.oneTicket === undefined ? {} : { oneTicket: offer.oneTicket }), bagsAsked: wanted };
      }
      const option = await this.optionWith(itinerary, index, offer);
      if (!option) throw new PlanError('FLIGHTS_CLASH', index > 0 ? 'That flight leaves too soon after your trip before it. Pick a later one, or change the earlier flight.' : 'It is too late to reach that flight now. Pick a later one.');
      picked = withPick(journey, option, request);
    }
    const next = [...journeys];
    next[index] = picked;
    if (index + 1 < next.length) next[index + 1] = await this.movedAfter(withJourneys(itinerary, next), index + 1);
    // Moving one journey on must not run into the one after it.
    for (let i = index + 2; i < next.length; i++) if (ms(next[i]!.segments[0]!.departAt) < this.soonestFor({ ...itinerary, journeys: next }, i)) next[i] = await this.movedAfter(withJourneys(itinerary, next), i);
    return repeatSwitches(itinerary, withJourneys(itinerary, this.fitTogether(next)));
  }

  /** When a journey can start at the earliest because of the one before it. The first one has no such time. */
  private soonestFor({ journeys }: Pick<Itinerary, 'journeys'>, index: number): number {
    return index ? ms(journeys[index - 1]!.arriveAt) + this.buffers.minimumStayMin * MINUTE : 0;
  }

  /** The journey as it is, or on the best flight that leaves late enough after the one before it. */
  private async movedAfter(itinerary: Itinerary, index: number): Promise<Journey> {
    const journey = itinerary.journeys[index]!;
    const soonest = this.soonestFor(itinerary, index);
    if (ms(journey.segments[0]!.departAt) >= soonest) return journey;
    for (const flight of (journey.flightList ?? []).filter((f) => ms(f.departAt) >= soonest).slice(0, MOST_MOVES)) {
      const option = await this.optionWith(itinerary, index, offerOf(flight));
      if (option) return withPick(journey, option, itinerary.request);
    }
    throw new PlanError('FLIGHTS_CLASH', 'That flight lands too late for your next one. Pick an earlier flight, or a later day for the next.');
  }

  /** A journey built around one flight that was found for it. Undefined when the traveller cannot be there in time. */
  private async optionWith({ request, rates, journeys }: Itinerary, index: number, offer: Offer): Promise<FlightOption | undefined> {
    const journey = journeys[index]!;
    const { direction, from, to, arriveBy, flightList = [] } = journey;
    const soonest = roundUp(this.now() + this.buffers.sameDayNoticeMin * MINUTE, 5);
    const window: StartWindow = arriveBy ? { departAfter: iso(soonest), arriveBy }
      : index ? this.startAfter(request, direction, from, journeys[index - 1]!) : startOn(request, request.departDate, from, soonest);
    const flights = [offer, ...flightList.filter((f) => f.offerId !== offer.offerId).map(offerOf)];
    const leg = await this.legPlanner(request, rates, { flights, only: offer.serviceKey }).plan(from, to, window);
    if ('failed' in leg || !leg.segments.some((s) => s.offer.serviceKey === offer.serviceKey)) return undefined;
    const built = buildJourney({ direction, from, to, ...(arriveBy ? { arriveBy } : {}) }, { segments: leg.segments, ...(leg.backup ? { backup: leg.backup } : {}) }, request, rates);
    return { id: randomUUID(), labels: ['your-pick'], segments: built.segments, ...(built.backup ? { backup: built.backup } : {}) };
  }

  /** Picks the flights of an earlier plan again, where the new one found them but does not offer them first. */
  async keepPicks(earlier: Itinerary, next: Itinerary): Promise<Itinerary> {
    let result = next;
    for (const { direction, segments } of earlier.journeys) {
      const flight = segments.find((s) => s.mode === 'flight');
      const listed = flight && result.journeys.find((j) => j.direction === direction)?.flightList?.find((f) => f.serviceKey === flight.serviceKey);
      if (!listed) continue;
      try {
        result = await this.pickFlight(result, direction, listed.offerId, flight.bagsAsked) ?? result;
      } catch (error) {
        // The new plan stands as it is. It says which bookings it no longer uses.
        if (!(error instanceof PlanError)) console.error(`A picked flight could not be kept. ${(error as Error).message}`);
      }
    }
    return result;
  }

  /** All about one flight in the list, and its price with more bags. Undefined when it is not there. */
  async flightDetails({ request, rates, journeys }: Itinerary, direction: Direction, offerId: string): Promise<FlightDetails | undefined> {
    const listed = journeys.find((j) => j.direction === direction)?.flightList?.find((f) => f.offerId === offerId);
    if (!listed) return undefined;
    const offer = offerOf(listed);
    const flight = priceOffer(offer, { ruleId: 'traveller-choice', reason: 'You picked this flight.' }, request, rates);
    const fareOf = (o: Offer, asked: Bags): BagFare => ({ asked, ...(o.bags ? { bags: o.bags } : {}), price: convert(o.fare, request.currency, rates), quote: o.quote });
    const asked = request.bags ?? NO_BAGS;
    const own = fareOf(offer, asked);
    const { flight: source } = this.providers;
    if (!source.priceWithBags || offer.provider !== source.name || offer.quote.kind !== 'live') return { flight, fares: [own] };
    // Only what adds to the bags that are in the price already.
    const has = { cabin: Math.max(asked.cabin, offer.bags?.cabin ?? 0), checked: Math.max(asked.checked, offer.bags?.checked ?? 0) };
    const more = BAG_CHOICES.filter((b) => b.cabin >= has.cabin && b.checked >= has.checked && !sameBags(b, has));
    const found = await Promise.allSettled(more.map((bags) => source.priceWithBags!(offer, bags, request.travellers ?? ONE_ADULT)));
    const fares = found.flatMap((f, i) => (f.status === 'fulfilled' && f.value ? [fareOf(f.value, more[i]!)] : []));
    return { flight, fares: [own, ...fares.sort((a, b) => a.price.amountMinor - b.price.amountMinor)], ...(fares.length < more.length ? { incomplete: true } : {}) };
  }

  /** What the flights of a plan cost on seven days. Undefined when they cannot be compared. */
  week(itinerary: Itinerary, start?: string): Promise<WeekPrices | undefined> {
    const zone = itinerary.journeys[0]!.from.timeZone;
    const today = localDate(iso(this.now()), zone);
    return weekPrices(itinerary, this.providers.flight, this.buffers, { start, today, last: localDate(iso(this.now() + MAX_DAYS_AHEAD * 1440 * MINUTE), zone) });
  }

  canCompareWeek(itinerary: Itinerary): boolean {
    return canCompareWeek(itinerary, this.providers.flight);
  }

  canStopOver(itinerary: Itinerary): boolean {
    return canStopOver(itinerary, this.providers.flight);
  }

  /** A few nights in a city on the way, priced. Undefined when nothing can be. */
  stopovers(itinerary: Itinerary): Promise<Stopovers | undefined> {
    return stopovers(itinerary, this.providers.flight);
  }

  /** How someone starting elsewhere can be at the airport around when this traveller is. */
  async joiner(itinerary: Itinerary, origin: TripRequest['origin']): Promise<Joiner> {
    const request = joinerRequest(itinerary, origin, this.buffers);
    const plan = await this.plan(request, [], { backups: false, effort: 'few' }).catch((error: unknown) => {
      if (!(error instanceof PlanError)) throw error;
      const reason = error.code === 'SAME_PLACE' ? 'That is where you meet, so there is no trip to plan.'
        : error.code === 'NO_ROUTE' ? `No way to get there from ${origin.label} was found.` : `Nothing found from ${origin.label} gets there around when you do.`;
      throw new PlanError(error.code, reason, 'origin');
    });
    return toJoiner(itinerary, plan, this.buffers);
  }

  /** The first journey made another way, such as by train where the plan flies. */
  async rivals(itinerary: Itinerary): Promise<Rival[]> {
    return rivals(itinerary, { providers: this.providers, thresholds: this.thresholds, buffers: this.buffers });
  }

  /** Everywhere that a budget and a time allow, from a door. One adult, one way. */
  async reach(from: TripRequest['origin'], wanted: { departDate: string; departTime: string; arriveDate: string; arriveTime: string; budget: Money }): Promise<Reach> {
    const origin = toPlace(from);
    const departAt = atLocal(wanted.departDate, wanted.departTime, origin.timeZone);
    const soonest = roundUp(this.now() + this.buffers.sameDayNoticeMin * MINUTE, 5);
    if (ms(departAt) > this.now() + MAX_DAYS_AHEAD * 1440 * MINUTE) throw new PlanError('INVALID_DATE', `Fares are only on sale ${MAX_DAYS_AHEAD} days ahead. Choose an earlier day.`, 'departDate');
    const { rates } = await this.providers.exchangeRates.rates();
    return reach(origin, { departAt: iso(Math.max(ms(departAt), soonest)), by: `${wanted.arriveDate}T${wanted.arriveTime}`, budget: wanted.budget, now: this.now() },
      { providers: this.providers, thresholds: this.thresholds, buffers: this.buffers, rates });
  }

  /** Looks for one flight again. Undefined when the source does not list it. Throws when the source does not answer. */
  async findAgain(flight: Segment, { bags: tripBags, travellers, cabin }: TripRequest): Promise<Offer | undefined> {
    const bags = flight.bagsAsked ?? tripBags;
    const offers = await this.providers.flight.search({
      pairs: [{ from: flight.from, to: flight.to }], departAfter: flight.departAt, fresh: true, ...(bags ? { bags } : {}), ...(travellers ? { travellers } : {}), ...(cabin ? { cabin } : {}),
    });
    if (offers.some((o) => o.quote.liveFailed)) throw new Error('The flight source did not answer.');
    return offers.find((o) => o.serviceKey === flight.serviceKey && o.quote.kind === 'live');
  }

  private validate(request: TripRequest, origin: Place, destination: Place): void {
    const different = (a: Place | TripRequest['origin'], b: Place | TripRequest['origin'], field: 'destination' | `more.${number}`) => {
      if (distanceKm(a, b) < 0.05) throw new PlanError('SAME_PLACE', 'The start and destination are the same place. Choose two different addresses.', field);
    };
    different(origin, destination, 'destination');
    // "Today" depends on where the trip starts, not on where the server or browser is.
    const today = DateTime.fromMillis(this.now(), { zone: origin.timeZone }).startOf('day');
    const check = (value: string, field: 'departDate' | 'returnDate' | `more.${number}`, name: string) => {
      const date = DateTime.fromISO(value, { zone: origin.timeZone });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !date.isValid) throw new PlanError('INVALID_DATE', `Enter a valid ${name} date.`, field);
      if (date > today.plus({ days: MAX_DAYS_AHEAD })) {
        throw new PlanError('INVALID_DATE', `Fares are only on sale ${MAX_DAYS_AHEAD} days ahead. Choose an earlier ${name} date.`, field);
      }
      return date;
    };
    if (check(request.departDate, 'departDate', 'departure') < today) {
      throw new PlanError('INVALID_DATE', 'The departure date has already passed where the trip starts.', 'departDate');
    }
    if (request.tripType === 'multi-city') {
      if (!request.more?.length) throw new PlanError('INVALID_DATE', 'Add at least one more trip.', 'more.0');
      if (request.more.length >= MAX_LEGS) throw new PlanError('INVALID_DATE', `Plan at most ${MAX_LEGS} trips at once.`, `more.${MAX_LEGS - 1}`);
      let before = request.departDate;
      for (const [i, leg] of request.more.entries()) {
        different(leg.origin, leg.destination, `more.${i}`);
        check(leg.departDate, `more.${i}`, 'departure');
        if (leg.departDate < before) throw new PlanError('INVALID_DATE', `Trip ${i + 2} leaves before trip ${i + 1}.`, `more.${i}`);
        before = leg.departDate;
      }
    }
    if (request.tripType === 'round-trip') {
      if (!request.returnDate) throw new PlanError('INVALID_DATE', 'Choose a return date.', 'returnDate');
      check(request.returnDate, 'returnDate', 'return');
      if (request.returnDate < request.departDate) {
        throw new PlanError('INVALID_DATE', 'The return date is before the departure date.', 'returnDate');
      }
    }
  }

  private async journey(
    legs: LegPlanner, direction: Direction, from: Place, to: Place,
    window: StartWindow, request: TripRequest, rates: Record<string, number>,
  ): Promise<Journey> {
    const leg = await legs.plan(from, to, window);
    if ('failed' in leg && window.arriveBy) {
      // Tell a time that is too early apart from a place that cannot be reached at all.
      const anyTime = await legs.plan(from, to, { departAfter: window.departAfter });
      if ('segments' in anyTime) {
        throw new PlanError(
          'TOO_EARLY', `Nothing found gets you to ${to.label} by ${request.arriveBy} on ${longDate(request.departDate)}. Choose a later time or day.`, 'departDate',
        );
      }
    }
    if ('failed' in leg) {
      throw new PlanError(
        'NO_ROUTE',
        `No way to travel from ${from.label} to ${to.label} was found. ${leg.failed.map((f) => `${f[0]!.toUpperCase()}${f.slice(1)}.`).join(' ')}${leg.failed.some((f) => f.includes('open water')) ? ' This app does not include ferries, so check for one.' : ''}`,
      );
    }
    const { arriveBy } = window;
    return buildJourney({ direction, from, to, ...(arriveBy ? { arriveBy } : {}) }, leg, request, rates);
  }
}

interface PlanOptions extends SearchEffort {
  /** False when only the cost and time matter, which saves searches. */
  backups?: boolean;
  /** Flights found a moment ago, which stay on offer whatever this search finds. */
  known?: Offer[];
}

/** When a journey can start on its day, and not before `soonest`. */
function startOn({ earliestTime }: TripRequest, date: string, from: Place, soonest = 0): StartWindow {
  const at = (time: string, minutes = 0) => iso(Math.max(ms(atLocal(date, time, from.timeZone)) + minutes * MINUTE, soonest));
  if (earliestTime !== ANY_TIME) return { departAfter: at(earliestTime) };
  return { departAfter: at(ANY_TIME, -EARLY_START_MIN), flightFrom: at(ANY_TIME), groundFrom: at(MORNING) };
}

/** Adds flights that an earlier search found to what this one did. */
function withKnown(found: Offer[], known: Offer[], { pairs, departAfter }: Parameters<Providers['flight']['search']>[0]): Offer[] {
  const day = (o: Offer) => localDate(o.departAt, o.from.timeZone);
  const live = found.filter((o) => o.quote.kind === 'live');
  // A search can also come back with the day after the one it was for.
  const days = new Set([localDate(departAfter, pairs[0]!.from.timeZone), ...live.map(day)]);
  const still = known.filter((o) => ms(o.departAt) >= ms(departAfter) && days.has(day(o)) && pairs.some((p) => p.from.code === o.from.code && p.to.code === o.to.code));
  if (!still.length) return found;
  // Estimates stand in for a source without an answer, and there is one.
  const kept = found.some((o) => o.quote.liveFailed) ? [] : found;
  const now = new Map(kept.map((o) => [o.offerId, o]));
  for (const o of still) if (!now.has(o.offerId) || (o.oneTicket && !now.get(o.offerId)!.oneTicket)) now.set(o.offerId, o);
  return [...now.values()];
}

const NO_BAGS: Bags = { cabin: 0, checked: 0 };
/** What the details of a flight are priced with. */
const BAG_CHOICES: Bags[] = [{ cabin: 1, checked: 0 }, { cabin: 1, checked: 1 }];
/** Flights to try before saying that two journeys do not fit. */
const MOST_MOVES = 4;
const sameBags = (a: Bags = NO_BAGS, b: Bags = NO_BAGS) => a.cabin === b.cabin && a.checked === b.checked;
const offerOf = ({ durationMin: _minutes, fareInDisplayCurrency: _fare, ...offer }: ListedFlight): Offer => offer;

/** Leaves out flights, and other ways to make the first hop, that leave before the traveller is back from the journey before. */
function withFlightsAfter(journey: Journey, soonest: number): Journey {
  const { flightOptions, flightOptionId, ...rest } = journey;
  const late = ([first, ...others]: Segment[]): Segment[] => {
    const { alternative, ...own } = first!;
    return [alternative && ms(alternative.departAt) >= Math.min(soonest, ms(own.departAt)) ? first! : own, ...others];
  };
  const fitting = flightOptions?.filter((o) => o.id === flightOptionId || ms(o.segments[0]!.departAt) >= soonest).map((o) => ({ ...o, segments: late(o.segments) }));
  const trimmed = { ...rest, segments: late(rest.segments) };
  return fitting && fitting.length > 1 ? { ...trimmed, flightOptions: fitting, flightOptionId } : trimmed;
}

/** Leaves out flights, and other ways to make a hop, that arrive too late for the next journey. */
function withFlightsBefore(journey: Journey, latest: number): Journey {
  const { flightOptions, flightOptionId, ...rest } = journey;
  const inTime = (segments: Segment[]) => segments.map(({ alternative, ...s }): Segment =>
    (alternative && (ms(alternative.arriveAt) <= latest || ms(alternative.arriveAt) <= ms(s.arriveAt)) ? { ...s, alternative } : s));
  const fitting = flightOptions?.filter((o) => o.id === flightOptionId || ms(o.segments.at(-1)!.arriveAt) <= latest)
    .map((o) => ({ ...o, segments: inTime(o.segments) }));
  const trimmed = { ...rest, segments: inTime(rest.segments) };
  return fitting && fitting.length > 1 ? { ...trimmed, flightOptions: fitting, flightOptionId } : trimmed;
}

function toPlace(input: TripRequest['origin']): Place {
  const airport = input.city ? undefined : airportAt(input);
  if (airport) return airportPlace(airport);
  return {
    label: input.label, lat: input.lat, lon: input.lon, kind: input.city ? 'city' : 'address',
    countryCode: input.countryCode?.toUpperCase() ?? nearestCity(input).city.countryCode,
    timeZone: timeZoneAt(input),
  };
}
