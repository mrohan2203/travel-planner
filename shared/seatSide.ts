/** Picks the left or right window from where the sun and the sights will be along the way. */
import type { FlownLeg } from './flightPath.ts';
import { LANDMARKS } from './landmarks.ts';
import { along, bearing, besideLine, HOUR, MINUTE, sunAt } from './sky.ts';

export type Side = 'left' | 'right';

export interface Sight {
  kind: 'sunrise' | 'sunset' | 'landmark';
  name: string;
  side: Side;
  /** After take-off. */
  afterMin: number;
}

export interface SeatAdvice {
  /** The side with more to see. Missing when neither has anything. */
  side?: Side;
  sights: Sight[];
  /** Minutes with the sun shining in on each side. */
  sunMin: Record<Side, number>;
  /** The side to choose to keep out of the sun. Missing when it makes little difference. */
  shade?: Side;
}

/** From cruising height the horizon is this far below level, so the sun shows early and goes late. */
const HIGH_HORIZON = -3.2;
/** Too close to straight ahead or behind to see from a side window. */
const BLIND_DEGREES = 20;
/** Time on the ground at each end of a gate-to-gate time. */
const [TAXI_OUT_MIN, TAXI_IN_MIN] = [15, 8];
/** Closer to the line than this could be on either side, because planes do not fly it exactly. */
const EITHER_SIDE_KM = 12;
const WORTH: Record<Sight['kind'], number> = { sunrise: 3, sunset: 3, landmark: 1.5 };
const MOST_LANDMARKS = 3;
/** Shade is worth a mention from this much less sun. */
const SUN_MATTERS_MIN = 30;

const sideOf = (relative: number): Side | undefined => {
  const turn = ((relative % 360) + 360) % 360;
  if (turn > BLIND_DEGREES && turn < 180 - BLIND_DEGREES) return 'right';
  if (turn > 180 + BLIND_DEGREES && turn < 360 - BLIND_DEGREES) return 'left';
  return undefined;
};

export function seatSide({ departs, arrives, from, to }: FlownLeg): SeatAdvice | undefined {
  if (!from || !to || arrives - departs < HOUR) return undefined;
  const [up, down] = [departs + TAXI_OUT_MIN * MINUTE, arrives - TAXI_IN_MIN * MINUTE];
  const steps = Math.max(24, Math.ceil((down - up) / (5 * MINUTE)));
  const stepMin = (down - up) / MINUTE / steps;
  const sights: Sight[] = [];
  const sunMin: Record<Side, number> = { left: 0, right: 0 };
  let before: number | undefined;
  for (let i = 0; i <= steps; i++) {
    const share = i / steps;
    const here = along(from, to, share);
    const heading = i < steps ? bearing(here, to) : bearing(along(from, to, 1 - 1 / steps), to);
    const { altitude, azimuth } = sunAt(up + (down - up) * share, here);
    const side = sideOf(azimuth - heading);
    // A sun high overhead does not shine in.
    if (side && altitude > HIGH_HORIZON && altitude < 60) sunMin[side] += stepMin;
    if (side && before !== undefined && (before < HIGH_HORIZON) !== (altitude < HIGH_HORIZON)) {
      const kind = altitude > before ? 'sunrise' : 'sunset';
      sights.push({ kind, name: kind === 'sunrise' ? 'Sunrise' : 'Sunset', side, afterMin: Math.round(share * stepMin * steps) });
    }
    before = altitude;
  }
  const landmarks = LANDMARKS.flatMap((mark): (Sight & { score: number })[] => {
    const { km, side, share } = besideLine(from, to, mark);
    if (km > mark.km || km < EITHER_SIDE_KM || share < 0.02 || share > 0.98) return [];
    const { altitude } = sunAt(up + (down - up) * share, along(from, to, share));
    if (altitude < 0 && !mark.lights) return [];
    return [{ kind: 'landmark', name: mark.name, side, afterMin: Math.round(share * stepMin * steps), score: 1 - km / mark.km }];
  }).sort((a, b) => b.score - a.score);
  // The nearest few on each side are enough to choose by.
  for (const side of ['left', 'right'] as const) sights.push(...landmarks.filter((l) => l.side === side).slice(0, MOST_LANDMARKS).map(({ score: _score, ...sight }) => sight));
  sights.sort((a, b) => a.afterMin - b.afterMin);

  const worth = (side: Side) => sights.reduce((total, s) => total + (s.side === side ? WORTH[s.kind] : 0), 0);
  const [left, right] = [worth('left'), worth('right')];
  const [sunLeft, sunRight] = [Math.round(sunMin.left), Math.round(sunMin.right)];
  return {
    ...(left === right ? {} : { side: left > right ? 'left' : 'right' }), sights, sunMin: { left: sunLeft, right: sunRight },
    ...(Math.abs(sunLeft - sunRight) >= SUN_MATTERS_MIN ? { shade: sunLeft > sunRight ? 'right' : 'left' } : {}),
  };
}
