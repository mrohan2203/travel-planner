/**
 * When to sleep, seek daylight and drink coffee, fitted around the flights.
 *
 * From CDC's Yellow Book, read in December 2026:
 * https://www.cdc.gov/yellow-book/hcp/travel-air-sea/jet-lag-disorder.html
 *   the body clock moves about 1 hour a day earlier or 1.5 hours a day later;
 *   light after the low point of the night, 2 to 4 hours before the usual waking time, moves it earlier, and light before it moves it later;
 *   bedtime can move by an hour a day in the 2 or 3 days before; coffee stops 6 hours before bed; naps last 20 to 30 minutes;
 *   for a stay of about 2 days it is better to keep to the time at home.
 * It leaves melatonin and other medicines out. It is general guidance and not medical advice.
 */
import type { AirportSpots } from './flightPath.ts';
import { flownLegs } from './flightPath.ts';
import { DAY, HOUR, HORIZON, MINUTE, offsetMinutes, sunAt } from './sky.ts';
import type { Journey } from './types.ts';

export const JET_LAG_SOURCE = 'https://www.cdc.gov/yellow-book/hcp/travel-air-sea/jet-lag-disorder.html';

export interface SleepHabit { bed: string; wake: string }
export const USUAL_SLEEP: SleepHabit = { bed: '23:00', wake: '07:00' };

export interface Span { from: number; to: number }

export interface FlightSleep {
  from: string;
  to: string;
  /** After take-off. Missing when it is day at the destination for the whole flight. */
  sleep?: { afterMin: number; minutes: number };
  /** The wait before the next flight. */
  layover?: { code: string; minutes: number; /** Night at the destination. */ rest: boolean; /** Coffee would still wear off before bed. */ coffee: boolean };
}

export interface JetLagDay {
  /** 0 is the day of arrival. */
  day: number;
  sleep: Span;
  /** Landing in the small hours leaves some of the night to sleep. */
  restUntil?: number;
  daylight?: Span & { /** The sun is not up, so indoor light has to do. */ indoors: boolean };
  shade?: Span;
  coffeeUntil?: number;
}

export interface JetLagPlan {
  kind: 'none' | 'stay-home' | 'adjust';
  /** How far the clock at the destination is from the body's, from -12 to 12 hours. */
  aheadHours: number;
  /** Whether to move the body clock earlier or later, and how many days that takes. */
  direction?: 'earlier' | 'later';
  days?: number;
  /** Bedtimes for the days before leaving, in local time at the start. */
  before: Span[];
  flights: FlightSleep[];
  after: JetLagDay[];
  /** For a short stay: the usual night at home, in the destination's time. */
  homeNight?: Span;
}

const [EARLIER_PER_DAY, LATER_PER_DAY] = [1, 1.5];
const LEAST_HOURS = 2;
const DAYS_BEFORE = 2;
const SHORT_STAY_MS = 2 * DAY;
/** The low point of the body's night, before the usual waking time. */
const LOW_BEFORE_WAKE = 3;
const LIGHT_HOURS = 3;
const COFFEE_BEFORE_BED = 6;
const MOST_DAYS_SHOWN = 5;
const [CLIMB_MIN, DESCENT_MIN, SHORTEST_SLEEP_MIN] = [45, 45, 60];

const hoursOf = (clock: string) => Number(clock.slice(0, 2)) + Number(clock.slice(3, 5)) / 60;
const mod = (n: number, size: number) => ((n % size) + size) % size;
const nearest = (hours: number) => mod(hours + 12, 24) - 12;
const overlap = (a: Span, b: Span): Span | undefined => {
  const span = { from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) };
  return span.to > span.from ? span : undefined;
};

/** The way round that takes fewer days. Far enough east, staying up later is quicker than getting up earlier. */
function shiftFor(aheadHours: number): { hours: number; days: number } {
  const [earlier, later] = [mod(aheadHours, 24), 24 - mod(aheadHours, 24)];
  return earlier / EARLIER_PER_DAY <= later / LATER_PER_DAY ? { hours: earlier, days: earlier / EARLIER_PER_DAY } : { hours: -later, days: later / LATER_PER_DAY };
}

/** `outbound` is given for the return, because a short stay leaves the body part of the way there. */
export function jetLag(journey: Journey, { habit = USUAL_SLEEP, outbound, comesBack, airports = {} }: {
  habit?: SleepHabit; outbound?: Journey; /** When the return journey leaves. */ comesBack?: string; airports?: AirportSpots;
} = {}): JetLagPlan | undefined {
  const flight = journey.segments.findLast((s) => s.mode === 'flight');
  if (!flight) return undefined;
  const to = flight.to;
  const [leaves, lands] = [Date.parse(journey.departAt), Date.parse(flight.arriveAt)];
  const there = offsetMinutes(lands, to.timeZone) / 60;
  const start = offsetMinutes(leaves, journey.from.timeZone) / 60;

  let body = start;
  if (outbound) {
    const home = offsetMinutes(Date.parse(outbound.departAt), outbound.from.timeZone) / 60;
    const [stay, wanted] = [leaves - Date.parse(outbound.arriveAt), shiftFor(nearest(start - home))];
    const done = stay <= SHORT_STAY_MS ? 0 : Math.min(1, (stay / DAY + DAYS_BEFORE) / Math.max(wanted.days, 0.01));
    body = home + wanted.hours * done;
  }
  const aheadHours = nearest(there - body);
  const [bed, wake] = [hoursOf(habit.bed), hoursOf(habit.wake)];
  const night = mod(wake - bed, 24) || 8;
  if (Math.abs(aheadHours) < LEAST_HOURS) return { kind: 'none', aheadHours, before: [], flights: [], after: [] };

  /** A clock hour on the date `day` days after the landing, where the traveller lands. */
  const midnight = Math.floor((lands + there * HOUR) / DAY) * DAY - there * HOUR;
  const at = (day: number, hour: number) => midnight + day * DAY + hour * HOUR;

  if (!outbound && comesBack && Date.parse(comesBack) - Date.parse(journey.arriveAt) <= SHORT_STAY_MS) {
    const from = midnight + mod(bed + aheadHours, 24) * HOUR;
    return { kind: 'stay-home', aheadHours, before: [], flights: [], after: [], homeNight: { from, to: from + night * HOUR } };
  }

  const shift = shiftFor(aheadHours);
  const sign = Math.sign(shift.hours);
  const perDay = sign > 0 ? EARLIER_PER_DAY : LATER_PER_DAY;
  // Going back, nobody starts to adjust while still away.
  const prepared = outbound ? 0 : Math.min(DAYS_BEFORE, Math.floor(Math.abs(shift.hours)));
  const startMidnight = Math.floor((leaves + start * HOUR) / DAY) * DAY - start * HOUR;
  const before = Array.from({ length: prepared }, (_, i): Span => {
    const from = startMidnight - (prepared - i) * DAY + (bed < 12 ? bed + 24 : bed) * HOUR - sign * (i + 1) * HOUR;
    return { from, to: from + night * HOUR };
  });

  const nights = Array.from({ length: 6 }, (_, i): Span => ({ from: at(i - 4, bed), to: at(i - 4, bed) + night * HOUR }));
  const coffeeOk = (time: number) => {
    const hour = mod((time - midnight) / HOUR, 24);
    return mod(hour - wake, 24) <= mod(bed - COFFEE_BEFORE_BED - wake, 24);
  };
  const legs = journey.segments.flatMap((s) => (s.mode === 'flight' ? flownLegs(s, airports) : []));
  const flights = legs.map(({ leg, departs, arrives }, i): FlightSleep => {
    const cruise = { from: departs + CLIMB_MIN * MINUTE, to: arrives - DESCENT_MIN * MINUTE };
    const best = nights.flatMap((n) => overlap(n, cruise) ?? []).sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    const minutes = best ? Math.round((best.to - best.from) / MINUTE) : 0;
    const next = legs[i + 1];
    const middle = next && (arrives + next.departs) / 2;
    return {
      from: leg.from.code, to: leg.to.code, ...(best && minutes >= SHORTEST_SLEEP_MIN ? { sleep: { afterMin: Math.round((best.from - departs) / MINUTE), minutes } } : {}),
      ...(next && middle ? { layover: { code: leg.to.code, minutes: Math.round((next.departs - arrives) / MINUTE), rest: nights.some((n) => middle >= n.from && middle < n.to), coffee: coffeeOk(middle) } } : {}),
    };
  });

  const total = Math.abs(shift.hours) - prepared;
  const days = Math.max(1, Math.ceil(total / perDay));
  const home = Date.parse(journey.arriveAt);
  const after: JetLagDay[] = [];
  for (let day = 0; day < Math.min(days, MOST_DAYS_SHOWN); day++) {
    const left = sign * Math.max(0, total - day * perDay);
    const bedAt = at(day, bed < 12 ? bed + 24 : bed);
    const awake: Span = { from: Math.max(at(day, wake), day === 0 ? lands + HOUR : 0), to: bedAt };
    // Landing in the small hours: the first full day starts after some sleep.
    if (awake.to - awake.from < HOUR) continue;
    const low = mod(wake - LOW_BEFORE_WAKE + left, 24);
    /** The hours just before or after the low point that fall in the waking day. */
    const window = (first: number) => [-24, 0, 24].flatMap((turn) => overlap({ from: at(day, first + turn), to: at(day, first + turn + LIGHT_HOURS) }, awake) ?? []).sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    const [seek, avoid] = sign > 0 ? [low, low - LIGHT_HOURS] : [low - LIGHT_HOURS, low];
    const useful = window(seek);
    // Asleep through the best hours, the nearest waking ones still help: the morning to move earlier, the evening to move later.
    const light = useful && useful.to - useful.from >= HOUR / 2 ? useful : sign > 0 ? { from: awake.from, to: Math.min(awake.to, awake.from + 2 * HOUR) } : { from: Math.max(awake.from, bedAt - 4 * HOUR), to: bedAt - 2 * HOUR };
    const dark = window(avoid);
    const coffeeUntil = bedAt - COFFEE_BEFORE_BED * HOUR;
    after.push({
      day, sleep: { from: bedAt, to: bedAt + night * HOUR },
      ...(day === 0 && home >= at(-1, bed) && at(0, wake) - home >= SHORTEST_SLEEP_MIN * MINUTE ? { restUntil: at(0, wake) } : {}),
      ...(light.to > light.from && !(dark && overlap(dark, light)) ? { daylight: { ...light, indoors: sunAt((light.from + light.to) / 2, to).altitude < HORIZON } } : {}),
      ...(dark && dark.to - dark.from >= HOUR / 2 ? { shade: dark } : {}),
      ...(coffeeUntil > awake.from ? { coffeeUntil } : {}),
    });
  }
  return { kind: 'adjust', aheadHours, direction: sign > 0 ? 'earlier' : 'later', days, before, flights, after };
}
