/** The globe, the clock and the sun, worked out by formula. Good to about a minute and half a degree, which is plenty for a window seat. */

export interface Spot { lat: number; lon: number }

const RAD = Math.PI / 180;
const EARTH_KM = 6371;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

type Vector = readonly [number, number, number];
const vector = ({ lat, lon }: Spot): Vector => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const angleOf = (a: Spot, b: Spot) => Math.acos(Math.min(1, Math.max(-1, dot(vector(a), vector(b)))));

/** The point this share of the shortest way from `a` to `b`. */
export function along(a: Spot, b: Spot, share: number): Spot {
  const angle = angleOf(a, b);
  if (angle < 1e-6) return a;
  const [p, q] = [Math.sin((1 - share) * angle) / Math.sin(angle), Math.sin(share * angle) / Math.sin(angle)];
  const [u, v] = [vector(a), vector(b)];
  const [x, y, z] = [p * u[0] + q * v[0], p * u[1] + q * v[1], p * u[2] + q * v[2]];
  return { lat: Math.asin(Math.min(1, Math.max(-1, z))) / RAD, lon: Math.atan2(y, x) / RAD };
}

/** Compass direction from `a` towards `b`, in degrees. */
export function bearing(a: Spot, b: Spot): number {
  const turn = (b.lon - a.lon) * RAD;
  const y = Math.sin(turn) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(turn);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** How far a place is from the line between two others, and on which side. `share` is where along the line it is nearest. */
export function besideLine(a: Spot, b: Spot, place: Spot): { km: number; side: 'left' | 'right'; share: number } {
  const normal = cross(vector(a), vector(b));
  const size = Math.hypot(...normal) || 1;
  const off = Math.asin(Math.min(1, Math.max(-1, dot(vector(place), normal) / size)));
  const [toPlace, total] = [angleOf(a, place), angleOf(a, b)];
  const ahead = Math.acos(Math.min(1, Math.max(-1, Math.cos(toPlace) / Math.cos(off))));
  const forward = Math.cos((bearing(a, place) - bearing(a, b)) * RAD) >= 0;
  return { km: Math.abs(off) * EARTH_KM, side: off > 0 ? 'left' : 'right', share: ((forward ? 1 : -1) * ahead) / (total || 1) };
}

/** Where the sun stands: degrees above the horizon, and its compass direction. */
export function sunAt(time: number, { lat, lon }: Spot): { altitude: number; azimuth: number } {
  const days = time / DAY + 2440587.5 - 2451545;
  const anomaly = (357.5291 + 0.98560028 * days) * RAD;
  const centre = 1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly);
  const longitude = (280.459 + 0.98564736 * days + centre) * RAD;
  const tilt = 23.4393 * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude));
  const sidereal = (280.46062 + 360.98564737 * days + lon) * RAD;
  const hour = sidereal - ascension;
  const altitude = Math.asin(Math.sin(lat * RAD) * Math.sin(declination) + Math.cos(lat * RAD) * Math.cos(declination) * Math.cos(hour));
  const azimuth = Math.atan2(-Math.sin(hour), Math.tan(declination) * Math.cos(lat * RAD) - Math.sin(lat * RAD) * Math.cos(hour));
  return { altitude: altitude / RAD, azimuth: (azimuth / RAD + 360) % 360 };
}

/** The edge of the sun touches the horizon, seen from the ground through the air. */
export const HORIZON = -0.833;
/** Enough light left to see the street. */
export const DUSK = -6;

/** The next sunrise and sunset after a time. Missing where the sun does neither for a day. */
export function nextSun(time: number, place: Spot): { rises?: number; sets?: number } {
  const found: { rises?: number; sets?: number } = {};
  const step = 10 * MINUTE;
  let before = sunAt(time, place).altitude - HORIZON;
  for (let t = time + step; t <= time + DAY && (found.rises === undefined || found.sets === undefined); t += step) {
    const now = sunAt(t, place).altitude - HORIZON;
    const kind = before < 0 && now >= 0 ? 'rises' : before >= 0 && now < 0 ? 'sets' : undefined;
    if (kind && found[kind] === undefined) found[kind] = t - step + (step * before) / (before - now);
    before = now;
  }
  return found;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** Minutes that a zone's clock is ahead of UTC at a time. */
export function offsetMinutes(time: number, timeZone: string): number {
  let clock = clocks.get(timeZone);
  if (!clock) clocks.set(timeZone, clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
  const part = Object.fromEntries(clock.formatToParts(time).map((p) => [p.type, Number(p.value)]));
  const there = Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute);
  return Math.round((there - Math.floor(time / MINUTE) * MINUTE) / MINUTE);
}
