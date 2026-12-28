/**
 * Decides how to travel one leg. This is the only place a mode is chosen.
 *
 * It works in three steps, and each is a table you can read top to bottom:
 *   1. BANDS   the leg's distance picks an order of preference.
 *   2. LIMITS  a mode outside its hard distance limits is ruled out.
 *   3. availability  a mode with no service on this leg, or a long wait for it, is ruled out.
 * Whatever is left, still in order of preference, is the answer. The planner
 * tries the first and moves down the list if a search comes back empty.
 *
 * The function is pure: it does no I/O, so its tests need no mocks.
 */
import type { Mode } from '../../../shared/types.ts';
import type { ModeThresholds } from './thresholds.ts';

/**
 * door-to-door: the whole journey, any mode allowed.
 * connector:    to or from an airport or station, so only walk, cab or transit.
 */
export type LegScope = 'door-to-door' | 'connector';

export type Availability = Record<Mode, { available: boolean; reason?: string; waitMin?: number }>;

export interface LegContext {
  distanceKm: number;
  scope: LegScope;
  /** Either end is an airport, or a bare city name, which stands for its airport. */
  cityName?: boolean;
  /** The sea is in the way, so a short flight can be the only link. */
  overWater?: boolean;
  availability: Availability;
}

export interface RankedMode {
  mode: Mode;
  ruleId: string;
  reason: string;
}

export interface ModeDecision {
  band: string;
  /** Usable modes, best first. Empty when the leg cannot be travelled. */
  ranked: RankedMode[];
  /** Modes that were ruled out, and why. */
  rejected: { mode: Mode; reason: string }[];
}

interface Band {
  id: string;
  maxKm: (t: ModeThresholds, scope: LegScope) => number;
  /** Leaves the row out when false. */
  when?: (leg: LegContext, t: ModeThresholds) => boolean;
  prefer: readonly Mode[];
  why: string;
}

const BANDS: readonly Band[] = [
  {
    id: 'walkable',
    maxKm: (t, scope) => (scope === 'connector' ? t.connectorWalkMaxKm : t.walkMaxKm),
    prefer: ['walk', 'cab', 'transit'],
    why: 'close enough to walk',
  },
  {
    id: 'short-hop',
    maxKm: (t) => t.cabHopMaxKm,
    prefer: ['cab', 'transit', 'walk'],
    why: 'a short hop, where a cab is quickest',
  },
  {
    id: 'local',
    maxKm: (t) => t.localMaxKm,
    prefer: ['transit', 'cab', 'train', 'flight'],
    why: 'a local trip, where transit is good value',
  },
  {
    id: 'city-names',
    maxKm: (t) => t.mediumMaxKm,
    when: (leg, t) => leg.cityName === true && leg.distanceKm >= t.cityFlightMinKm,
    prefer: ['flight', 'train', 'transit', 'cab'],
    why: 'far enough to fly from airport to airport',
  },
  {
    id: 'medium',
    maxKm: (t) => t.mediumMaxKm,
    prefer: ['train', 'transit', 'cab', 'flight'],
    why: 'a medium distance, which suits rail or coach',
  },
  {
    id: 'long',
    maxKm: () => Infinity,
    prefer: ['flight', 'train', 'transit', 'cab'],
    why: 'a long distance, where flying is quickest',
  },
];

const LIMITS: Record<Mode, (t: ModeThresholds) => { minKm: number; maxKm: number }> = {
  walk: (t) => ({ minKm: 0, maxKm: t.walkLimitKm }),
  cab: (t) => ({ minKm: 0, maxKm: t.cabLimitKm }),
  transit: (t) => ({ minKm: 0, maxKm: t.transitLimitKm }),
  train: (t) => ({ minKm: t.trainMinKm, maxKm: t.trainLimitKm }),
  flight: (t) => ({ minKm: t.flightMinKm, maxKm: Infinity }),
};

const limitsOf = (mode: Mode, t: ModeThresholds, overWater = false) =>
  (mode === 'flight' && overWater ? { minKm: t.waterFlightMinKm, maxKm: Infinity } : LIMITS[mode](t));

/** Lets the planner skip asking a provider about a leg it could never serve. */
export function withinLimits(mode: Mode, distanceKm: number, thresholds: ModeThresholds, overWater = false): boolean {
  const { minKm, maxKm } = limitsOf(mode, thresholds, overWater);
  return distanceKm >= minKm && distanceKm <= maxKm;
}

const CONNECTOR_MODES: readonly Mode[] = ['walk', 'cab', 'transit'];

export const MODE_NAMES: Record<Mode, string> = {
  walk: 'walking',
  cab: 'a cab',
  transit: 'public transit',
  train: 'the train',
  flight: 'a flight',
};

const km = (n: number) => (n < 10 ? `${n.toFixed(1)} km` : `${Math.round(n)} km`);

export function chooseModes(leg: LegContext, thresholds: ModeThresholds): ModeDecision {
  const band = BANDS.find((b) => leg.distanceKm <= b.maxKm(thresholds, leg.scope) && (b.when?.(leg, thresholds) ?? true))!;
  const ranked: RankedMode[] = [];
  const rejected: ModeDecision['rejected'] = [];
  /** A long wait still beats not travelling, so these come after everything else. */
  const lastResort: Mode[] = [];

  for (const mode of band.prefer) {
    if (leg.scope === 'connector' && !CONNECTOR_MODES.includes(mode)) continue;

    const { minKm, maxKm } = limitsOf(mode, thresholds, leg.overWater);
    if (leg.distanceKm > maxKm) {
      rejected.push({ mode, reason: `${km(leg.distanceKm)} is over the ${km(maxKm)} limit` });
      continue;
    }
    if (leg.distanceKm < minKm) {
      rejected.push({ mode, reason: `${km(leg.distanceKm)} is under the ${km(minKm)} minimum` });
      continue;
    }
    const { available, reason, waitMin } = leg.availability[mode];
    if (!available) {
      rejected.push({ mode, reason: reason ?? 'no service on this leg' });
      continue;
    }
    if (waitMin !== undefined && waitMin > thresholds.transitWaitMaxMin) {
      rejected.push({ mode, reason: `${reason ?? 'closed at that hour'}, and the wait would be ${waitMin} min` });
      lastResort.push(mode);
      continue;
    }
    ranked.push({ mode, ruleId: `${band.id}/${mode}`, reason: explain(leg, band, mode, rejected) });
  }
  for (const mode of lastResort) {
    const others = rejected.filter((r) => r.mode !== mode);
    ranked.push({ mode, ruleId: `${band.id}/${mode}`, reason: `At ${km(leg.distanceKm)}, ${MODE_NAMES[mode]} is the only option left, with a long wait. Ruled out: ${others.map((r) => `${MODE_NAMES[r.mode]} (${r.reason})`).join(', ')}.` });
  }
  return { band: band.id, ranked, rejected };
}

function explain(leg: LegContext, band: Band, mode: Mode, rejected: ModeDecision['rejected']): string {
  const distance = km(leg.distanceKm);
  if (mode === band.prefer[0]) return `${distance} is ${band.why}.`;
  return rejected.length
    ? `At ${distance}, ${MODE_NAMES[mode]} is the best option left. Ruled out: ${rejected.map((r) => `${MODE_NAMES[r.mode]} (${r.reason})`).join(', ')}.`
    : `At ${distance}, ${MODE_NAMES[mode]} is the next choice.`;
}
