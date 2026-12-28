/** Each flight of a journey with its real instants and the places it joins. */
import { MINUTE, type Spot } from './sky.ts';
import type { FlightLeg, Segment } from './types.ts';

export interface FlownLeg {
  leg: FlightLeg;
  /** Milliseconds, gate to gate. */
  departs: number;
  arrives: number;
  /** Missing until the place of a stop is known. */
  from?: Spot;
  to?: Spot;
}

/** The airports on the way, by code. */
export type AirportSpots = Record<string, Spot & { timeZone: string; countryCode: string }>;

/** The codes of the airports where the traveller changes planes. The ends are in the segment already. */
export const stopCodes = (segments: Segment[]): string[] =>
  [...new Set(segments.flatMap((s) => (s.flights ?? []).slice(1).map((f) => f.from.code)))].sort();

export function flownLegs(segment: Segment, airports: AirportSpots): FlownLeg[] {
  const legs = segment.flights ?? [];
  let clock = Date.parse(segment.departAt);
  return legs.map((leg, i): FlownLeg => {
    const departs = clock;
    // The last landing is taken from the segment, so rounding never adds up.
    const arrives = i === legs.length - 1 ? Date.parse(segment.arriveAt) : departs + leg.durationMin * MINUTE;
    clock = arrives + (leg.layoverMin ?? 0) * MINUTE;
    return {
      leg, departs, arrives,
      from: i === 0 ? segment.from : airports[leg.from.code], to: i === legs.length - 1 ? segment.to : airports[leg.to.code],
    };
  });
}
