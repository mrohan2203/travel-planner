/** Validates a trip request and assembles the full itinerary, one journey per direction. */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import type { Itinerary, Joiner, Journey, Money, Offer, Place, Reach, Rival, Segment, Stopovers, TripRequest, WeekPrices } from '../../../shared/types.ts';
import { airportAt, airportPlace, nearestCity, timeZoneAt } from '../data/world.ts';
import type { Providers, TimeWindow } from '../providers/types.ts';
import type { ModeThresholds, TimingBuffers } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';
import { sum } from '../util/money.ts';
import { addMinutes, atLocal, iso, localDate, MINUTE, ms, roundUp } from '../util/time.ts';
import { PlanError } from './errors.ts';
import { buildJourney, longDate, startDate, withFlight } from './journeys.ts';
import { joinerRequest, toJoiner } from './joiner.ts';
import { LegPlanner } from './legs.ts';
import { reach } from './reach.ts';
import { rivals } from './rivals.ts';
import { canStopOver, stopovers } from './stopovers.ts';
import { canCompareWeek, weekPrices } from './weekPrices.ts';
import { providersFor } from './party.ts';

const MAX_DAYS_AHEAD = 330;
const ITINERARY_LIFETIME_MIN = 30;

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

  async plan(request: TripRequest, avoidedServices: string[] = [], { backups = true } = {}): Promise<Itinerary> {
    const origin = toPlace(request.origin);
    const destination = toPlace(request.destination);
    this.validate(request, origin, destination);

    const { rates, note: ratesNote, link: ratesLink } = await this.providers.exchangeRates.rates();
    const legs = new LegPlanner({
      providers: providersFor(this.providers, request.travellers),
      travellers: request.travellers,
      thresholds: this.thresholds,
      buffers: this.buffers,
      rates,
      avoid: new Set(avoidedServices),
      usdPerHour: request.hourValueUsd,
      bags: request.bags,
      backups,
    });

    const soonest = roundUp(this.now() + this.buffers.sameDayNoticeMin * MINUTE, 5);
    const startOut = Math.max(ms(atLocal(request.departDate, request.earliestTime, origin.timeZone)), soonest);
    const arriveBy = request.arriveBy && atLocal(request.departDate, request.arriveBy, destination.timeZone);
    if (arriveBy && ms(arriveBy) <= soonest) {
      throw new PlanError('INVALID_DATE', 'That arrival time is too soon to reach. Choose a later one.', 'departDate');
    }
    let outbound = await this.journey(legs, 'outbound', origin, destination, arriveBy ? { departAfter: iso(soonest), arriveBy } : { departAfter: iso(startOut) }, request, rates);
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
      const startBack = Math.max(
        ms(atLocal(request.returnDate!, request.earliestTime, destination.timeZone)),
        roundUp(ms(outbound.arriveAt) + this.buffers.minimumStayMin * MINUTE, 5),
      );
      const back = await this.journey(legs, 'return', destination, origin, { departAfter: iso(startBack) }, request, rates);
      // The other way to make the first hop can leave earlier.
      const starts = ({ segments: [first] }: { segments: Segment[] }) => [first!, first!.alternative ?? first!].map((s) => ms(s.departAt));
      const firstReturn = Math.min(...[back, ...(back.flightOptions ?? [])].flatMap(starts));
      journeys.splice(0, 1, withFlightsBefore(outbound, firstReturn - this.buffers.minimumStayMin * MINUTE), back);
    }

    const createdAt = iso(this.now());
    return {
      id: randomUUID(),
      createdAt,
      expiresAt: addMinutes(createdAt, ITINERARY_LIFETIME_MIN),
      request,
      journeys,
      totalFare: sum(journeys.map((j) => j.totalFare), request.currency),
      rates,
      ratesNote,
      ratesLink,
      avoidedServices,
    };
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
    const plan = await this.plan(request, [], { backups: false }).catch((error: unknown) => {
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
  async findAgain(flight: Segment, { bags, travellers }: TripRequest): Promise<Offer | undefined> {
    const offers = await this.providers.flight.search({
      pairs: [{ from: flight.from, to: flight.to }], departAfter: flight.departAt, fresh: true, ...(bags ? { bags } : {}), ...(travellers ? { travellers } : {}),
    });
    if (offers.some((o) => o.quote.liveFailed)) throw new Error('The flight source did not answer.');
    return offers.find((o) => o.serviceKey === flight.serviceKey && o.quote.kind === 'live');
  }

  private validate(request: TripRequest, origin: Place, destination: Place): void {
    if (distanceKm(origin, destination) < 0.05) {
      throw new PlanError('SAME_PLACE', 'The start and destination are the same place. Choose two different addresses.', 'destination');
    }
    // "Today" depends on where the trip starts, not on where the server or browser is.
    const today = DateTime.fromMillis(this.now(), { zone: origin.timeZone }).startOf('day');
    const check = (value: string, field: 'departDate' | 'returnDate', name: string) => {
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
    if (request.tripType === 'round-trip') {
      if (!request.returnDate) throw new PlanError('INVALID_DATE', 'Choose a return date.', 'returnDate');
      check(request.returnDate, 'returnDate', 'return');
      if (request.returnDate < request.departDate) {
        throw new PlanError('INVALID_DATE', 'The return date is before the departure date.', 'returnDate');
      }
    }
  }

  private async journey(
    legs: LegPlanner, direction: Journey['direction'], from: Place, to: Place,
    window: TimeWindow, request: TripRequest, rates: Record<string, number>,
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

/** Leaves out flights, and other ways to make a hop, that arrive too late for the return journey, so any two choices fit together. */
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
