/**
 * Everything the helper can do to a trip. Each action goes through the same
 * code as the buttons on screen, so the helper can do nothing a traveller could
 * not. None of them buys, pays or cancels anything on another site.
 */
import { z } from 'zod';
import { recheckedOn, wholeTrip } from '../../../shared/cost.ts';
import { partyOf, partyProblem, partyText } from '../../../shared/party.ts';
import { ANY_TIME, cabinOf, goesTo } from '../../../shared/trip.ts';
import type { Booking, Itinerary, Journey, Money, PricedOffer, Segment, TripRequest } from '../../../shared/types.ts';
import { currentStep, reportSegment } from '../booking/checklist.ts';
import type { TripStore } from '../booking/store.ts';
import { DISPLAY_CURRENCIES } from '../data/countries.ts';
import { chooseFlight, switchSegment } from '../planner/journeys.ts';
import type { TripPlanner } from '../planner/tripPlanner.ts';
import { decimalsOf, money } from '../util/money.ts';
import { iso, localClock } from '../util/time.ts';

export type Trip = { itinerary: Itinerary } | { booking: Booking };

export interface TripServices {
  store: TripStore;
  planner: Pick<TripPlanner, 'plan' | 'week' | 'canCompareWeek'>;
  /** Looks up the price of a flight again and saves what was found. */
  checkPrice(booking: Booking, segmentId: string): Promise<Booking>;
  /** Makes and saves another plan for a booking that did not work out. */
  replan(booking: Booking): Promise<Itinerary>;
}

/** Something the action could not do, worded for the helper to pass on. */
export class ActionError extends Error {}

interface Action<Input> {
  description: string;
  input: z.ZodType<Input>;
  run(actions: TripActions, input: Input): unknown;
}
const action = <Input>(a: Action<Input>) => a;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give dates as YYYY-MM-DD.');

export const ACTIONS = {
  compare_week: action({
    description: 'Gets the lowest flight price on seven days, for the whole party and on one ticket. Use it for questions about cheaper days. Prices are for the flights alone, without rides. A round trip moves as a whole. A day with "not checked" was not answered and may still have flights.',
    input: z.object({ start_date: date.optional().describe('First of the seven days. Leave it out to put the day of the trip in the middle.') }),
    run: (a, { start_date }) => a.week(start_date),
  }),
  choose_flight: action({
    description: 'Changes the plan to another flight listed in flight_options. Use it when the traveller asks for that flight, or for the cheapest, fastest or fewest changes. Only before booking has started.',
    input: z.object({ option_id: z.string() }),
    run: (a, { option_id }) => a.change((i) => chooseFlight(i, option_id), 'There is no such flight option.'),
  }),
  switch_ride: action({
    description: 'Changes one hop from a cab to transit or back, where the hop has "or_take". Only before booking has started.',
    input: z.object({ part_id: z.string() }),
    run: (a, { part_id }) => a.change((i) => switchSegment(i, part_id), 'That part has no other way to travel.'),
  }),
  change_trip: action({
    description: 'Plans the trip again with other dates, times, travellers or bags. It takes up to 30 seconds and replaces the plan on screen, so use it only when the traveller asked for the change. It cannot change the start or destination: the traveller does that with Edit trip. Give only what changes. Moving the departure of a round trip does not move its return.',
    input: z.object({
      depart_date: date.optional(), return_date: date.optional(),
      earliest_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe('Earliest time to leave, HH:mm.'),
      adults: z.number().int().min(1).max(9).optional(), children: z.number().int().min(0).max(8).optional().describe('Aged 2 to 11.'), infants: z.number().int().min(0).max(4).optional().describe('Under 2.'),
      cabin_bags: z.number().int().min(0).max(1).optional().describe('For each traveller.'), checked_bags: z.number().int().min(0).max(2).optional().describe('For each traveller.'),
    }),
    run: (a, input) => a.changeTrip(input),
  }),
  check_price: action({
    description: 'Looks up the price of a flight again on the site it will be booked on, and updates the trip. Use it before the traveller pays, or when they ask whether a price still holds. Only for a flight that is still to be booked.',
    input: z.object({ part_id: z.string() }),
    run: (a, { part_id }) => a.checkPrice(part_id),
  }),
  mark_part: action({
    description: 'Records what the traveller says happened on another site. Use it only when their latest message says plainly that they booked the part, or that it was not available. Never infer it. It books nothing itself. Parts are booked in order, so only the current step can be marked.',
    input: z.object({
      part_id: z.string(), outcome: z.enum(['booked', 'unavailable']), reference: z.string().trim().max(60).optional().describe('Booking reference, if the traveller gave it.'),
      paid_amount: z.number().min(0).max(10_000_000).optional().describe('What they paid for everyone, if they said.'), paid_currency: z.enum(DISPLAY_CURRENCIES as [string, ...string[]]).optional(),
    }),
    run: (a, input) => a.markPart(input),
  }),
  find_new_plan: action({
    description: 'Makes another plan after a part was marked as not available. It avoids that service and keeps what is already booked where it can.',
    input: z.object({}),
    run: (a) => a.findNewPlan(),
  }),
};
export type ActionName = keyof typeof ACTIONS;

export class TripActions {
  trip: Trip;
  /** True once an action changed the trip, so that the screen has to follow. */
  changed = false;
  private readonly services: TripServices;

  constructor(trip: Trip, services: TripServices) {
    this.trip = trip;
    this.services = services;
  }

  /** Runs one action with whatever input arrived. Throws ActionError, or a PlanError from planning. */
  async run(name: string, input: unknown): Promise<unknown> {
    if (!Object.hasOwn(ACTIONS, name)) throw new ActionError('There is no such tool.');
    const { input: schema, run } = ACTIONS[name as ActionName] as Action<unknown>;
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new ActionError(`The input is not valid. ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' ')}`);
    return run(this, parsed.data);
  }

  async week(start?: string) {
    const itinerary = 'booking' in this.trip ? this.trip.booking.itinerary : this.trip.itinerary;
    const week = await this.services.planner.week(itinerary, start);
    if (!week) throw new ActionError('The days of this trip cannot be compared. That needs a trip by air, planned from a time to leave.');
    return { source: week.source, days: week.days.map(({ departDate, returnDate, price }) => ({
      depart: departDate, ...(returnDate ? { return: returnDate } : {}), lowest: price === undefined ? 'not checked' : price ? amount(price) : 'no flight found',
    })) };
  }

  async change(make: (itinerary: Itinerary) => Itinerary | undefined, otherwise: string) {
    const changed = make(await this.planned());
    if (!changed) throw new ActionError(otherwise);
    await this.services.store.saveItinerary(changed);
    return this.show({ itinerary: changed });
  }

  async changeTrip(wanted: {
    depart_date?: string; return_date?: string; earliest_time?: string; adults?: number; children?: number; infants?: number; cabin_bags?: number; checked_bags?: number;
  }) {
    const now = await this.planned();
    // A fresh plan would forget what the traveller booked for the plan before.
    if (now.held) throw new ActionError('Part of this trip is already booked, so its dates and travellers cannot be changed here.');
    const { request } = now;
    if (wanted.return_date && request.tripType !== 'round-trip') throw new ActionError('This is a one-way trip. The traveller can make it a round trip with Edit trip.');
    if (request.more && (wanted.depart_date ?? request.departDate) > request.more[0]!.departDate) throw new ActionError('That is after the next flight of this multi-city trip. The traveller can change the other days with Edit trip.');
    const party = partyOf(request);
    const travellers = { adults: wanted.adults ?? party.adults, children: wanted.children ?? party.children, infants: wanted.infants ?? party.infants };
    const problem = partyProblem(travellers);
    if (problem) throw new ActionError(problem);
    const next: TripRequest = {
      ...request, travellers,
      departDate: wanted.depart_date ?? request.departDate, ...(request.returnDate ? { returnDate: wanted.return_date ?? request.returnDate } : {}), earliestTime: wanted.earliest_time ?? request.earliestTime,
      ...(wanted.cabin_bags !== undefined || wanted.checked_bags !== undefined ? { bags: { cabin: wanted.cabin_bags ?? request.bags?.cabin ?? 0, checked: wanted.checked_bags ?? request.bags?.checked ?? 0 } } : {}),
    };
    const itinerary = await this.services.planner.plan(next);
    // Booking may have started on the old plan in the meantime.
    await this.planned();
    await this.services.store.saveItinerary(itinerary);
    return this.show({ itinerary });
  }

  async checkPrice(partId: string) {
    const booking = await this.booked();
    const segment = segmentIn(booking, partId);
    const site = segment && recheckedOn(segment);
    const step = booking.segments.find((r) => r.segmentId === partId);
    if (!site || step?.status !== 'to_book') throw new ActionError('Only a flight with a live price that is still to be booked can be looked up again.');
    const checked = await this.services.checkPrice(booking, partId);
    this.show({ booking: checked });
    const found = checked.segments.find((r) => r.segmentId === partId)?.priceCheck;
    const now = segmentIn(checked, partId)!;
    return { site, result: found?.result ?? 'failed', price_now: amount(now.fareInDisplayCurrency), ...(found?.was ? { price_before: amount(found.was) } : {}) };
  }

  async markPart({ part_id, outcome, reference, paid_amount, paid_currency }: { part_id: string; outcome: 'booked' | 'unavailable'; reference?: string; paid_amount?: number; paid_currency?: string }) {
    const booking = await this.booked();
    if (currentStep(booking)?.segmentId !== part_id) throw new ActionError('That is not the current step.');
    const paid = paid_amount === undefined ? undefined : money(paid_amount, paid_currency ?? booking.itinerary.request.currency);
    if (!reportSegment(booking, part_id, { outcome, reference, paid })) throw new ActionError('That part cannot be marked now.');
    await this.services.store.saveBooking(booking);
    return this.show({ booking });
  }

  async findNewPlan() {
    const booking = await this.booked();
    if (!booking.failure) throw new ActionError('No part of this trip was marked as not available.');
    return this.show({ itinerary: await this.services.replan(booking) });
  }

  private async planned(): Promise<Itinerary> {
    if ('booking' in this.trip) throw new ActionError('Booking has started, so the plan cannot be changed any more. The traveller can start again with Plan a new trip.');
    const { id } = this.trip.itinerary;
    if (await this.services.store.bookingFor(id)) throw new ActionError('Booking has started, so the plan cannot be changed any more.');
    const itinerary = await this.services.store.itinerary(id);
    if (!itinerary) throw new ActionError('These fares have expired. The traveller has to plan the trip again.');
    return itinerary;
  }

  private async booked(): Promise<Booking> {
    if (!('booking' in this.trip)) throw new ActionError('Booking has not started. The traveller starts it with the Book button.');
    const booking = await this.services.store.booking(this.trip.booking.id);
    if (!booking) throw new ActionError('This trip was deleted.');
    return booking;
  }

  private show(trip: Trip) {
    this.trip = trip;
    this.changed = true;
    return describeTrip(trip);
  }
}

const segmentIn = (booking: Booking, id: string) => booking.itinerary.journeys.flatMap((j) => j.segments).find((s) => s.id === id);
const amount = ({ amountMinor, currency }: Money) => `${(amountMinor / 10 ** decimalsOf(currency)).toFixed(decimalsOf(currency))} ${currency}`;
const PRICE_KIND = { live: 'live', tariff: 'published rate', estimate: 'estimate, not on sale', entered: 'typed in by the traveller' } as const;
const numbers = (s: Segment) => s.flights?.map((f) => f.number ?? f.airline).join(' then ') ?? s.serviceName;
const when = (at: string, zone: string) => localClock(at, zone);

/** The trip as the helper sees it. Booking references are left out, because it has no use for them. */
export function describeTrip(trip: Trip) {
  const booking = 'booking' in trip ? trip.booking : undefined;
  const itinerary = 'booking' in trip ? trip.booking.itinerary : trip.itinerary;
  const { request } = itinerary;
  const steps = booking && {
    booking: {
      status: booking.failure ? `Stopped: ${booking.failure.message}` : booking.status, booked_so_far: amount(booking.totalFare), current_step: currentStep(booking)?.segmentId ?? null,
      steps: booking.segments.filter((r) => r.status !== 'not_required').map((r) => ({
        part_id: r.segmentId, status: r.status, book_on: r.links?.[0]?.site, ...(r.paid ? { paid: amount(r.paid) } : {}),
        ...(r.priceCheck ? { price_checked: `${r.priceCheck.result} at ${r.priceCheck.at.slice(0, 16)} UTC` } : {}),
      })),
    },
  };
  return {
    today: iso(Date.now()).slice(0, 10), stage: booking ? 'booking' : 'planning',
    asked_for: {
      from: request.origin.label, to: goesTo(request), type: request.tripType, cabin: cabinOf(request), depart: request.departDate, ...(request.returnDate ? { return: request.returnDate } : {}),
      ...(request.more ? { then: request.more.map((leg) => ({ from: leg.origin.label, to: leg.destination.label, depart: leg.departDate })) } : {}),
      ...(request.arriveBy ? { arrive_by: request.arriveBy } : request.earliestTime === ANY_TIME ? {} : { earliest_time: request.earliestTime }), travellers: partyText(partyOf(request)), bags_each: request.bags ?? 'a small bag only',
    },
    total: amount(itinerary.totalFare), ...steps,
    journeys: itinerary.journeys.map((j) => describeJourney(j)),
  };
}

function describeJourney(j: Journey) {
  return {
    direction: j.direction, leaves: when(j.departAt, j.from.timeZone), arrives: when(j.arriveAt, j.to.timeZone), minutes: j.durationMin, cost: amount(j.totalFare),
    parts: j.segments.map((s) => ({
      part_id: s.id, ...describeOffer(s), ...(s.alternative ? { or_take: describeOffer(s.alternative) } : {}), why: s.decision.reason,
    })),
    ...(j.flightOptions ? { flight_options: j.flightOptions.map((o) => {
      const { money: cost, minutes } = wholeTrip(o.segments);
      const flight = o.segments.find((s) => s.mode === 'flight');
      return { option_id: o.id, in_use: o.id === j.flightOptionId, labels: o.labels, flight: flight && numbers(flight), airline: flight?.serviceName, price_kind: flight && PRICE_KIND[flight.quote.kind], changes: (flight?.flights?.length ?? 1) - 1, whole_journey_cost: amount(cost), whole_journey_minutes: minutes };
    }) } : {}),
    ...(j.lateChecks ? { spare_time: j.lateChecks.map((c) => ({ step: c.label, spare_minutes: c.spareMin, tight: c.tight })) } : {}),
    ...(j.backup ? { next_flight_if_missed: { flight: j.backup.serviceName, leaves: when(j.backup.departAt, j.backup.from.timeZone), arrives: when(j.backup.arriveAt, j.to.timeZone), price: amount(j.backup.fareInDisplayCurrency) } } : {}),
    ...(j.notices.length ? { notices: j.notices } : {}),
  };
}

function describeOffer(s: PricedOffer) {
  return {
    mode: s.mode, service: s.serviceName, from: s.from.label, to: s.to.label, leaves: when(s.departAt, s.from.timeZone), arrives: when(s.arriveAt, s.to.timeZone), minutes: s.durationMin,
    price: amount(s.fareInDisplayCurrency), price_kind: PRICE_KIND[s.quote.kind],
    ...(s.flights ? { flights: s.flights.map((f) => ({ number: f.number ?? 'not known', airline: f.airline, from: f.from.code, to: f.to.code, leaves: f.departLocal, arrives: f.arriveLocal })), one_ticket: s.oneTicket ?? 'not known' } : {}),
    ...(s.bagsMissing ? { bags: 'The bags asked for are not in this price.' } : {}),
    ...(s.sellers ? { prices_by_site: s.sellers.map((x) => ({ site: x.site, price: amount(x.fareInDisplayCurrency), price_kind: PRICE_KIND[x.quote.kind], ...(x.includes ? { includes: x.includes } : {}) })) } : {}),
    ...(s.stops ? { stops: s.stops.map((x) => ({ airport: x.code, minutes: x.minutes, overnight: x.overnight, separate_tickets: x.separateTickets, ...(x.border ? { border: x.border.text, source: x.border.link.label } : {}) })) } : {}),
    ...(s.entry ? { entry: s.entry.text, source: s.entry.link.label } : {}),
  };
}
