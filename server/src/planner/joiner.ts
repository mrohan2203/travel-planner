/** Plans the trip of someone who starts elsewhere, so that they are at the airport around when the traveller on screen is. */
import type { Itinerary, Joiner, Place, Segment, TripRequest } from '../../../shared/types.ts';
import { wholeTrip } from '../../../shared/cost.ts';
import type { TimingBuffers } from '../rules/thresholds.ts';
import { decimalsOf } from '../util/money.ts';
import { addMinutes, localClock, minutesBetween } from '../util/time.ts';
import { arrivalMinutes } from './legs.ts';

/** The first one there waits for the other this long at most, because the plan also aims to be a little early. */
const MAY_WAIT_MIN = 60;
/** What an hour of waiting counts for, in US dollars, when choosing between flights. */
const USD_PER_HOUR = 40;

/** When a traveller is out of the airport or station after this segment. */
const outOf = ({ mode, from, to, arriveAt }: Segment, buffers: TimingBuffers): string =>
  addMinutes(arriveAt, mode === 'flight' ? arrivalMinutes(from, to, buffers) : mode === 'train' ? buffers.stationExitMin : 0);

/** Where the last flight or train comes in and when the traveller is out of there, or else the destination itself. */
export function meetingPoint({ journeys }: Itinerary, buffers: TimingBuffers): { place: Place; at: string } {
  const { segments, to, arriveAt } = journeys[0]!;
  const i = segments.findLastIndex((s) => s.mode === 'flight' || s.mode === 'train');
  return i < 0 ? { place: to, at: arriveAt } : { place: segments[i]!.to, at: outOf(segments[i]!, buffers) };
}

/** The trip to ask the planner for. */
export function joinerRequest(itinerary: Itinerary, origin: TripRequest['origin'], buffers: TimingBuffers): TripRequest {
  const { place, at } = meetingPoint(itinerary, buffers);
  const [date, time] = localClock(addMinutes(at, MAY_WAIT_MIN), place.timeZone).split('T') as [string, string];
  const { currency, bags } = itinerary.request;
  return {
    origin, destination: { label: place.label, lat: place.lat, lon: place.lon, countryCode: place.countryCode },
    tripType: 'one-way', departDate: date, arriveBy: time, earliestTime: '00:00', currency, ...(bags ? { bags } : {}),
  };
}

/** The best of the flights planned, counting the time that either person would wait. */
export function toJoiner(main: Itinerary, plan: Itinerary, buffers: TimingBuffers): Joiner {
  const { place, at } = meetingPoint(main, buffers);
  const { currency } = main.request;
  const journey = plan.journeys[0]!;
  const ways = (journey.flightOptions ?? [journey]).map(({ segments }) => {
    const { money } = wholeTrip(segments);
    const readyAt = outOf(segments.at(-1)!, buffers);
    const wait = Math.abs(minutesBetween(readyAt, at));
    return { segments, money, readyAt, weighed: money.amountMinor / 10 ** decimalsOf(currency) / plan.rates[currency]! + (wait / 60) * USD_PER_HOUR };
  });
  const { segments, money, readyAt } = ways.reduce((a, b) => (b.weighed < a.weighed ? b : a));
  const ride = segments.findLast((s) => s.mode === 'flight' || s.mode === 'train') ?? segments.at(-1)!;
  return {
    from: journey.from.label, meetAt: at, meetPlace: place, leavesAt: segments[0]!.departAt, leavesFrom: segments[0]!.from,
    serviceName: ride.serviceName, readyAt, cost: money,
    live: segments.every((s) => s.mode !== 'flight' || s.quote.kind === 'live'),
    ...(ride.link ? { link: ride.link } : {}),
  };
}
