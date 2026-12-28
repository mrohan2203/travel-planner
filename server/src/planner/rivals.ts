/** Plans the first journey of a trip by the way it does not use, so that the two can be compared from door to door. */
import type { Itinerary, Mode, Rival } from '../../../shared/types.ts';
import type { Providers } from '../providers/types.ts';
import type { ModeThresholds, TimingBuffers } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';
import { buildJourney } from './journeys.ts';
import { LegPlanner } from './legs.ts';
import { providersFor } from './party.ts';

/** The mode that covers the most ground. */
const mainMode = (segments: { mode: Mode; distanceKm: number }[]): Mode => segments.reduce((a, b) => (b.distanceKm > a.distanceKm ? b : a)).mode;

const NAMES: Record<Mode, string> = { flight: 'By plane', train: 'By train', transit: 'By coach', cab: 'By cab', walk: 'On foot' };

export async function rivals(itinerary: Itinerary, { providers, thresholds, buffers }: { providers: Providers; thresholds: ModeThresholds; buffers: TimingBuffers }): Promise<Rival[]> {
  const { request, rates } = itinerary;
  const journey = itinerary.journeys[0]!;
  const { from, to, direction } = journey;
  const main = mainMode(journey.segments);
  const km = distanceKm(from, to);
  // Too far for anything but a plane, or close enough that nobody would fly.
  if (main === 'flight' ? km > thresholds.trainLimitKm : km < thresholds.flightMinKm) return [];
  const other: ModeThresholds = main === 'flight'
    ? { ...thresholds, mediumMaxKm: thresholds.trainLimitKm, cityFlightMinKm: Infinity }
    : { ...thresholds, mediumMaxKm: thresholds.localMaxKm };
  const legs = new LegPlanner({
    providers: providersFor(providers, request.travellers), travellers: request.travellers, cabin: request.cabin, bags: request.bags, thresholds: other, buffers, rates, avoid: new Set(), usdPerHour: request.hourValueUsd, backups: false,
  });
  const leg = await legs.plan(from, to, { departAfter: journey.departAt });
  if ('failed' in leg) return [];
  const { segments } = buildJourney({ direction, from, to }, { segments: leg.segments }, request, rates);
  const mode = mainMode(segments);
  return mode === main ? [] : [{ name: NAMES[mode], segments }];
}
