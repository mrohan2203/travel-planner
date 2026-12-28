/** Two ways to make a journey, set off from the door at the same moment. */
import { flownLegs, type AirportSpots } from './flightPath.ts';
import { along, MINUTE, type Spot } from './sky.ts';
import type { Mode, Money, Segment } from './types.ts';
import { wholeTrip } from './cost.ts';

export interface Stage {
  kind: Mode | 'wait';
  /** Minutes from the door. */
  from: number;
  to: number;
  start: Spot;
  end: Spot;
}

export interface Racer {
  name: string;
  stages: Stage[];
  minutes: number;
  cost: Money;
  /** Every fare in it is a price on sale. */
  live: boolean;
}

const spot = ({ lat, lon }: Spot): Spot => ({ lat, lon });

export function racer(name: string, segments: Segment[], airports: AirportSpots): Racer {
  const zero = Date.parse(segments[0]!.departAt);
  const after = (time: number) => Math.round((time - zero) / MINUTE);
  const stages: Stage[] = [];
  const add = (stage: Stage) => {
    const last = stages.at(-1);
    // Whatever lies between two rides is waiting.
    if (last && stage.from > last.to) stages.push({ kind: 'wait', from: last.to, to: stage.from, start: last.end, end: last.end });
    stages.push(stage);
  };
  for (const s of segments) {
    const legs = flownLegs(s, airports);
    if (legs.length && legs.every((l) => l.from && l.to)) for (const l of legs) add({ kind: 'flight', from: after(l.departs), to: after(l.arrives), start: spot(l.from!), end: spot(l.to!) });
    else add({ kind: s.mode, from: after(Date.parse(s.departAt)), to: after(Date.parse(s.arriveAt)), start: spot(s.from), end: spot(s.to) });
  }
  const { minutes, money } = wholeTrip(segments);
  return { name, stages, minutes, cost: money, live: segments.every((s) => s.mode === 'walk' || s.quote.kind === 'live' || s.quote.kind === 'entered') };
}

/** Where a racer is this many minutes after leaving, and what they are doing. */
export function racerAt({ stages }: Racer, minutes: number): { at: Spot; stage?: Stage } {
  const stage = stages.find((s) => minutes < s.to);
  if (!stage) return { at: stages.at(-1)!.end };
  return { at: along(stage.start, stage.end, Math.max(0, (minutes - stage.from) / (stage.to - stage.from))), stage };
}

export type TimeUse = 'moving' | 'flying' | 'waiting';
export function timeSpent({ stages }: Racer): Record<TimeUse, number> {
  const spent = { moving: 0, flying: 0, waiting: 0 };
  for (const s of stages) spent[s.kind === 'flight' ? 'flying' : s.kind === 'wait' ? 'waiting' : 'moving'] += s.to - s.from;
  return spent;
}
