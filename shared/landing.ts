/** The first two hours after a landing: the light, the body clock, and what still runs. */
import { DUSK, HORIZON, HOUR, MINUTE, nextSun, offsetMinutes, sunAt } from './sky.ts';
import type { Journey, Place, Segment } from './types.ts';

export type Light = 'day' | 'dusk' | 'night';
export type BodyState = 'asleep' | 'waking' | 'awake' | 'winding down';

export interface Landing {
  at: Place;
  lands: number;
  /** Out of the airport, once passport control and bags are done. */
  out: number;
  light: Light;
  outLight: Light;
  sun: { rises?: number; sets?: number };
  /** Minutes after midnight on the clock the traveller's body is still on. */
  bodyMinutes: number;
  body: BodyState;
  /** How far the clock there is from the one at the start. */
  aheadMin: number;
  transit?: { first: string; last: string; assumed: boolean; running: boolean; /** Minutes until the last one leaves, or until the first one when it is shut. */ minutes: number };
  /** The ride planned from the airport. */
  next?: Segment;
  /** At the end of the journey, when that is not the airport. */
  home?: number;
}

/** The plan's own allowance for leaving an airport, for a trip that ends there. */
const [DOMESTIC_OUT_MIN, INTERNATIONAL_OUT_MIN] = [30, 60];
const DAY_MIN = 1440;
const wrap = (minutes: number) => ((Math.round(minutes) % DAY_MIN) + DAY_MIN) % DAY_MIN;
const clockMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

export function lightAt(time: number, place: Place): Light {
  const { altitude } = sunAt(time, place);
  return altitude >= HORIZON ? 'day' : altitude >= DUSK ? 'dusk' : 'night';
}

const bodyState = (minutes: number): BodyState =>
  (minutes >= 23 * 60 || minutes < 6 * 60 ? 'asleep' : minutes < 8 * 60 ? 'waking' : minutes < 21 * 60 ? 'awake' : 'winding down');

export function landing(journey: Journey): Landing | undefined {
  const i = journey.segments.findLastIndex((s) => s.mode === 'flight');
  const flight = journey.segments[i];
  if (!flight) return undefined;
  const at = flight.to;
  const lands = Date.parse(flight.arriveAt);
  const next = journey.segments[i + 1];
  const abroad = flight.from.countryCode !== at.countryCode;
  const out = next ? lands + (next.before?.minutes ?? 0) * MINUTE : lands + (abroad ? INTERNATIONAL_OUT_MIN : DOMESTIC_OUT_MIN) * MINUTE;
  const [there, start] = [offsetMinutes(lands, at.timeZone), offsetMinutes(lands, journey.from.timeZone)];
  const bodyMinutes = wrap(lands / MINUTE + start);
  const hours = flight.transitHours;
  let transit: Landing['transit'];
  if (hours) {
    const now = wrap(out / MINUTE + there);
    const [first, last] = [clockMinutes(hours.first), clockMinutes(hours.last)];
    const running = now >= first && now <= last;
    transit = { ...hours, running, minutes: running ? last - now : wrap(first - now) };
  }
  return {
    at, lands, out, light: lightAt(lands, at), outLight: lightAt(out, at), sun: nextSun(lands, at), bodyMinutes, body: bodyState(bodyMinutes),
    aheadMin: there - start, ...(transit ? { transit } : {}), ...(next ? { next, home: Date.parse(journey.arriveAt) } : {}),
  };
}

/** Whether the ground is still dark in the two hours that follow. */
export const staysDark = ({ lands, light, sun }: Landing): boolean => light === 'night' && !(sun.rises !== undefined && sun.rises < lands + 2 * HOUR);
