/** Follows a trip on the day: moves the plan along when something runs late, and finds the next step. */
import type { Journey, LateCheck, RunningStatus, Segment } from './types.ts';

export type Running = Record<string, RunningStatus>;

/** One flight number of a segment, or the segment itself (leg 0) for a train. */
export const delayKey = (segmentId: string, leg = 0): string => `${segmentId}:${leg}`;

export interface LiveLeg {
  key: string;
  /** Planned and expected instants, in milliseconds. */
  departs: number;
  arrives: number;
  expectedDeparts: number;
  expectedArrives: number;
  running?: RunningStatus;
}

export interface LiveSegment {
  segment: Segment;
  departs: number;
  arrives: number;
  expectedDeparts: number;
  expectedArrives: number;
  legs: LiveLeg[];
  /** Minutes the ride to a late flight or train could wait, if check-in stays open. */
  couldWaitMin: number;
  state: 'done' | 'now' | 'next' | 'later';
}

export interface LiveJourney {
  segments: LiveSegment[];
  expectedArrives: number;
  /** The checks of the plan, with the time to spare that is left now. */
  checks: LateCheck[];
  /** The first thing that no longer fits. */
  broken?: { kind: LateCheck['kind'] | 'cancelled'; label: string };
}

const MINUTE = 60_000;

export function followJourney(journey: Journey, running: Running, now: number): LiveJourney {
  let shift = 0;
  let cancelled: string | undefined;
  /** How late each check starts from, and how late the thing it must catch is. */
  const late: { kind: LateCheck['kind']; minutes: number }[] = [];

  const segments = journey.segments.map((segment, i): LiveSegment => {
    const [departs, arrives] = [Date.parse(segment.departAt), Date.parse(segment.arriveAt)];
    if (segment.mode !== 'flight' && segment.mode !== 'train') {
      // A ride cannot start before the traveller is there. Being early changes nothing.
      const moved = Math.max(0, shift) * MINUTE;
      shift = Math.max(0, shift);
      return { segment, departs, arrives, expectedDeparts: departs + moved, expectedArrives: arrives + moved, legs: [], couldWaitMin: 0, state: 'later' };
    }

    let clock = departs;
    const count = segment.flights?.length ?? 1;
    const legs = Array.from({ length: count }, (_, n): LiveLeg => {
      const flight = segment.flights?.[n];
      const legDeparts = clock;
      // The last landing is taken from the segment, so rounding never adds up.
      const legArrives = n === count - 1 ? arrives : legDeparts + (flight?.durationMin ?? 0) * MINUTE;
      clock = legArrives + (flight?.layoverMin ?? 0) * MINUTE;
      const key = delayKey(segment.id, n);
      const status = running[key];
      if (status?.cancelled) cancelled ??= flight?.number ?? segment.serviceName;
      return {
        key, departs: legDeparts, arrives: legArrives, ...(status ? { running: status } : {}),
        expectedDeparts: legDeparts + (status?.departLate ?? 0) * MINUTE, expectedArrives: legArrives + (status?.arriveLate ?? 0) * MINUTE,
      };
    });
    if (i > 0) late.push({ kind: 'reach-hub', minutes: shift - (legs[0]!.running?.departLate ?? 0) });
    for (let n = 1; n < legs.length; n++) late.push({ kind: 'change', minutes: (legs[n - 1]!.running?.arriveLate ?? 0) - (legs[n]!.running?.departLate ?? 0) });
    shift = legs.at(-1)!.running?.arriveLate ?? 0;
    return { segment, departs, arrives, expectedDeparts: legs[0]!.expectedDeparts, expectedArrives: legs.at(-1)!.expectedArrives, legs, couldWaitMin: 0, state: 'later' };
  });

  segments.forEach((s, i) => {
    const next = segments[i + 1];
    if (next?.legs.length && !s.legs.length) s.couldWaitMin = Math.max(0, Math.round((next.expectedDeparts - next.departs - (s.expectedDeparts - s.departs)) / MINUTE));
  });
  const at = segments.findIndex((s) => now < s.expectedArrives);
  segments.forEach((s, i) => { s.state = at < 0 || i < at ? 'done' : i > at ? 'later' : now >= s.expectedDeparts ? 'now' : 'next'; });

  late.push({ kind: 'deadline', minutes: shift });
  // Checks and lateness are both in the order of travel, so each kind is matched in turn.
  const queue = [...late];
  const checks = (journey.lateChecks ?? []).map((check): LateCheck => {
    const found = queue.findIndex((l) => l.kind === check.kind);
    const minutes = found < 0 ? 0 : queue.splice(found, 1)[0]!.minutes;
    const spareMin = check.spareMin - minutes;
    return { ...check, spareMin, tight: check.tight || (minutes > 0 && spareMin < 30) };
  });
  // A plan that was already short of the usual minimum is not broken until something runs late.
  const failed = checks.find((c, i) => c.spareMin < 0 && c.spareMin < journey.lateChecks![i]!.spareMin);
  return {
    segments, checks, expectedArrives: segments.at(-1)!.expectedArrives,
    ...(cancelled ? { broken: { kind: 'cancelled' as const, label: cancelled } } : failed ? { broken: { kind: failed.kind, label: failed.label } } : {}),
  };
}
