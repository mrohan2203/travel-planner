/** Works out how late each step of a journey can run before the next one is lost. */
import type { LateCheck, Segment } from '../../../shared/types.ts';
import { airportByCode } from '../data/world.ts';
import { separateAt } from '../data/alliances.ts';
import { LATE_LIMITS as L } from '../rules/thresholds.ts';
import { minutesBetween } from '../util/time.ts';

const HOW: Record<string, string> = { cab: 'Cab', transit: 'Transit', walk: 'Walk', train: 'Train' };

export function lateChecks(segments: Segment[], arriveBy?: string): LateCheck[] {
  const checks: LateCheck[] = [];
  const add = (kind: LateCheck['kind'], label: string, spareMin: number) =>
    checks.push({ kind, label, spareMin, tight: spareMin < L.tightMin });

  segments.forEach((s, i) => {
    const previous = segments[i - 1];
    if (previous && (s.mode === 'flight' || s.mode === 'train')) {
      const closes = s.mode === 'train' ? L.trainDoorsMin
        : s.from.countryCode === s.to.countryCode ? L.domesticBagDropMin : L.internationalBagDropMin;
      add('reach-hub', `${HOW[previous.mode] ?? 'Trip'} to ${s.from.label}`, minutesBetween(previous.arriveAt, s.departAt) - closes);
    }
    s.flights?.forEach((leg, n) => {
      const next = s.flights![n + 1];
      if (!next || leg.layoverMin === undefined) return;
      const countries = new Set([leg.from.code, leg.to.code, next.to.code].map((code) => airportByCode(code)?.countryCode));
      add('change', `Change at ${leg.to.name} (${leg.to.code})`, leg.layoverMin - (separateAt(s, n) ? L.separateTicketsChangeMin : countries.size === 1 ? L.domesticChangeMin : L.internationalChangeMin));
    });
  });
  if (arriveBy) add('deadline', 'Being there on time', minutesBetween(segments.at(-1)!.arriveAt, arriveBy));
  return checks;
}
