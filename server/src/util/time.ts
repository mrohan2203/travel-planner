import { DateTime } from 'luxon';

export const MINUTE = 60_000;

export const ms = (iso: string): number => Date.parse(iso);
export const iso = (time: number): string => new Date(time).toISOString();
export const addMinutes = (isoTime: string, minutes: number): string => iso(ms(isoTime) + minutes * MINUTE);
export const minutesBetween = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / MINUTE);
export const roundUp = (time: number, stepMin: number): number =>
  Math.ceil(time / (stepMin * MINUTE)) * stepMin * MINUTE;

export const localDate = (isoTime: string, zone: string): string =>
  DateTime.fromISO(isoTime, { zone }).toISODate()!;

/** A wall-clock date and HH:mm time at a place, as a UTC instant. */
export const atLocal = (date: string, time: string, zone: string): string =>
  DateTime.fromISO(`${date}T${time}`, { zone }).toUTC().toISO()!;

/** The clock at a place, such as "2027-01-01T08:40". */
export const localClock = (isoTime: string, zone: string): string => DateTime.fromISO(isoTime, { zone }).toFormat("yyyy-MM-dd'T'HH:mm");

/** Minutes since local midnight. */
export function localMinutes(isoTime: string, zone: string): number {
  const t = DateTime.fromISO(isoTime, { zone });
  return t.hour * 60 + t.minute;
}
