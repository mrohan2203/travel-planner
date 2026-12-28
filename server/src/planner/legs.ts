/**
 * Turns one leg into bookable segments. The rules module ranks the modes; this
 * class asks the providers for them in that order and uses the first that has
 * a service at the right time.
 */
import { ONE_ADULT, seatsOf } from '../../../shared/party.ts';
import type { Bags, Cabin, Decision, FlightLabel, Mode, Offer, Place, Travellers } from '../../../shared/types.ts';
import { separateAt } from '../data/alliances.ts';
import { borderClosed, countryName } from '../data/borders.ts';
import { roadDistanceKm } from '../data/roads.ts';
import { airportPlace, airportsNear, CITY_AIRPORT_KM, routesFrom } from '../data/world.ts';
import type { GroundQuery, Providers, SearchEffort, TimeWindow } from '../providers/types.ts';
import { chooseModes, MODE_NAMES, withinLimits, type Availability, type LegScope } from '../rules/modeRules.ts';
import type { ModeThresholds, TimingBuffers } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';
import { convert, decimalsOf } from '../util/money.ts';
import { addMinutes, atLocal, iso, localDate, MINUTE, minutesBetween, ms } from '../util/time.ts';
import { chooseFlights, listFlights } from './flightChoice.ts';

/** When a whole trip can start. */
export interface StartWindow extends TimeWindow {
  /** No flight before this, where the ride to the airport may start earlier. */
  flightFrom?: string;
  /** When to leave at the earliest on a trip without a flight, so that nobody is sent off in the middle of the night. */
  groundFrom?: string;
}

export interface PlannedSegment {
  offer: Offer;
  decision: Decision;
  /** A cab for the same hop when the rules picked transit, or transit when they picked a cab. */
  alternative?: { offer: Offer; decision: PlannedSegment['decision'] };
}

/** The whole leg planned around one of the flights on offer. */
export interface PlannedOption {
  labels: FlightLabel[];
  segments: PlannedSegment[];
  backup?: PlannedBackup;
}

/** The next flight that gets there, and when it reaches the door. */
export interface PlannedBackup {
  offer: Offer;
  arriveAt: string;
}

/** `flightOptions` includes the plan in `segments`, which comes first. `listed` is every flight found, the best overall first. */
export type LegResult = { segments: PlannedSegment[]; flightOptions?: PlannedOption[]; listed?: Offer[]; backup?: PlannedBackup } | { failed: string[] };

export interface PlanningContext extends SearchEffort {
  providers: Providers;
  thresholds: ModeThresholds;
  buffers: TimingBuffers;
  rates: Record<string, number>;
  /** Service keys that must not be used again. */
  avoid: ReadonlySet<string>;
  /** What an hour is worth to the traveller. */
  usdPerHour?: number;
  /** Bags that flight prices should include. */
  bags?: Bags;
  /** Everyone the prices are for. */
  travellers?: Travellers;
  cabin?: Cabin;
  /** The service key of the one flight to plan with, when the traveller picked it. */
  only?: string;
  /** False when only the cost and time matter, which saves searches. */
  backups?: boolean;
}

const WALK_KMH = 4.8;
/** Hub and address this close count as the same place. */
const SAME_PLACE_KM = 0.15;
/** How time is weighed against a cheaper fare when picking a train or flight, unless the traveller says. */
const USD_PER_HOUR = 40;
const USD_PER_CONNECTOR_KM = 2;
/** What it is worth to avoid one change of plane. */
const USD_PER_STOP = 60;
/** The same for a change between separate tickets, where a late first flight can cost the traveller a new second one. */
const USD_PER_SEPARATE_TICKET = 150;
/** How many of the best trains or flights to try before giving up on the mode. */
const MAX_ATTEMPTS = 6;
/** A missed flight is replaced by one that leaves at least this much later. */
const BACKUP_AFTER_MIN = 30;
/** Another way to the airport or station is no use if it gets there this much sooner, such as the last train of the night before. */
const LONGEST_EXTRA_WAIT_MIN = 120;
/** Faster than any airliner on a whole flight, so no flight is missed when working back from an arrival time. */
const FASTEST_FLIGHT_KMH = 950;
/** With this many flights that arrive in time, the day before is not searched. */
const ENOUGH_FLIGHTS = 3;
/** Direct flights to this many places make an airport worth a longer ride. */
const BUSY_AIRPORT = 25;

export const checkInMinutes = (from: Place, to: Place, b: TimingBuffers) =>
  from.countryCode === to.countryCode ? b.domesticCheckInMin : b.internationalCheckInMin;
export const arrivalMinutes = (from: Place, to: Place, b: TimingBuffers) =>
  from.countryCode === to.countryCode ? b.domesticArrivalMin : b.internationalArrivalMin;

interface HubPair {
  from: Place;
  to: Place;
  boardingMin: number;
  exitMin: number;
}

export class LegPlanner {
  private readonly ctx: PlanningContext;

  constructor(ctx: PlanningContext) {
    this.ctx = ctx;
  }

  async plan(from: Place, to: Place, { groundFrom, ...window }: StartWindow, scope: LegScope = 'door-to-door'): Promise<LegResult> {
    const km = distanceKm(from, to);
    if (scope === 'connector' && km <= SAME_PLACE_KM) return { segments: [] };

    const closed = borderClosed(from.countryCode, to.countryCode);
    const byLand: TimeWindow = { ...(window.arriveBy ? { arriveBy: window.arriveBy } : {}), departAfter: groundFrom ?? window.departAfter };
    const roadKm = closed ? undefined : roadDistanceKm(from, to);
    const noRoad = closed ? `the border between ${countryName(from.countryCode)} and ${countryName(to.countryCode)} is closed to travellers` : 'open water is in the way';
    const overWater = roadKm === undefined && !closed;
    const ground: GroundQuery | undefined = roadKm === undefined ? undefined : { from, to, roadKm, ...byLand };
    const hubs = await this.findHubs(from, to, km, scope, overWater);
    const availability = await this.checkAvailability(ground, noRoad, hubs, km);
    const decision = chooseModes({ distanceKm: km, scope, cityName: from.kind !== 'address' || to.kind !== 'address', overWater, availability }, this.ctx.thresholds);

    const failed = decision.rejected.map((r) => `${MODE_NAMES[r.mode]}: ${r.reason}`);
    const inRange = (mode: Mode) => withinLimits(mode, km, this.ctx.thresholds);
    let note = '';
    for (const choice of decision.ranked) {
      const why: Decision = { ruleId: choice.ruleId, reason: note + choice.reason };
      if (choice.mode === 'cab' && inRange('transit') && availability.transit.reason) why.note = sentence(availability.transit.reason);
      if (choice.mode === 'train' || choice.mode === 'flight') {
        // Ahead of the train only while it is direct. Changing planes takes longer than the rail trip.
        // A hop over water too short for a usual flight is only worth it without a change.
        const nonstop = choice.mode === 'flight' && (choice.ruleId === 'city-names/flight' || km < this.ctx.thresholds.flightMinKm);
        let { options, listed } = await this.viaHubs(choice.mode, hubs[choice.mode].pairs, from, to, choice.mode === 'flight' ? window : byLand, why, nonstop);
        // Nothing useful flies from the small airports nearby, so look further for busier ones.
        if (!options.length && choice.mode === 'flight' && !nonstop) ({ options, listed } = await this.viaHubs('flight', this.busierAirports(from, to), from, to, window, why));
        if (options.length) {
          const { segments, backup } = options[0]!;
          return { segments, ...(listed ? { listed } : {}), ...(backup ? { backup } : {}), ...(options.length > 1 ? { flightOptions: options } : {}) };
        }
      } else {
        const segments = await this.direct(choice.mode, ground!, why, (mode) => availability[mode].available && inRange(mode));
        if (segments) return { segments };
      }
      failed.push(`${MODE_NAMES[choice.mode]}: ${choice.mode === 'flight' ? 'no suitable flights found, direct or with a change' : 'no departure fits'}`);
      note = `No departure by ${choice.mode} fits the timing. `;
    }
    return { failed };
  }

  // --- What is available -------------------------------------------------

  private async findHubs(from: Place, to: Place, km: number, scope: LegScope, overWater: boolean) {
    const { thresholds: t, buffers: b, providers } = this.ctx;
    const hubs = {
      train: { pairs: [] as HubPair[], reason: 'no rail line links these places' },
      flight: { pairs: [] as HubPair[], reason: 'no suitable airports' },
    };
    if (scope === 'connector') return hubs;

    if (withinLimits('train', km, t)) {
      const route = await providers.train.findRoute(from, to, t.stationSearchKm);
      if (route) hubs.train.pairs.push({ ...route, boardingMin: b.stationBoardingMin, exitMin: b.stationExitMin });
    }

    if (withinLimits('flight', km, t, overWater)) {
      const near = (p: Place) => {
        // The traveller named this airport, so no other will do, unless no airline flies from it.
        if (p.kind === 'airport' && Object.keys(routesFrom(p.code!)).length) return [p];
        const own = p.kind === 'city' ? airportsNear(p, CITY_AIRPORT_KM, t.airportCandidates) : [];
        const reached = (km: number, limit: number) => airportsNear(p, km, limit, (a) => !borderClosed(p.countryCode, a.countryCode));
        const close = own.length ? own : reached(t.airportSearchKm, t.airportCandidates);
        return (close.length ? close : reached(t.remoteAirportSearchKm, 1)).map(airportPlace);
      };
      const [origins, destinations] = [near(from), near(to)];
      for (const [place, found] of [[from, origins], [to, destinations]] as const) {
        if (!found.length) {
          hubs.flight.reason = `no airport can be reached by road within ${t.remoteAirportSearchKm} km of ${place.label}`;
          return hubs;
        }
      }
      hubs.flight.pairs.push(...this.airportPairs(from, to, origins, destinations));
    }
    return hubs;
  }

  private airportPairs(from: Place, to: Place, origins: Place[], destinations: Place[]): HubPair[] {
    const { buffers: b } = this.ctx;
    return origins.flatMap((a) => destinations
      // Skip pairs where getting to and from the airports is as long as the trip itself.
      .filter((z) => a.code !== z.code && distanceKm(from, a) + distanceKm(z, to) < distanceKm(from, to))
      .map((z) => ({ from: a, to: z, boardingMin: checkInMinutes(a, z, b), exitMin: arrivalMinutes(a, z, b) })));
  }

  /** Airports with flights to many places, up to the longest ride the rules allow. */
  private busierAirports(from: Place, to: Place): HubPair[] {
    const { thresholds: t } = this.ctx;
    const near = (p: Place) => (p.kind === 'airport' ? [p] : airportsNear(p, t.remoteAirportSearchKm, t.airportCandidates,
      (a) => !borderClosed(p.countryCode, a.countryCode) && Object.keys(routesFrom(a.code)).length >= BUSY_AIRPORT).map(airportPlace));
    return this.airportPairs(from, to, near(from), near(to));
  }

  private async checkAvailability(
    ground: GroundQuery | undefined,
    why: string,
    hubs: Awaited<ReturnType<LegPlanner['findHubs']>>,
    km: number,
  ): Promise<Availability> {
    const { providers, thresholds } = this.ctx;
    const noRoad = { available: false, reason: why };
    const ask = async (mode: 'cab' | 'transit') => {
      if (!ground) return noRoad;
      // Out of range anyway, so the rules reject it without a provider call.
      if (!withinLimits(mode, km, thresholds)) return { available: true };
      return providers[mode].coverage(ground);
    };
    const [cab, transit] = await Promise.all([ask('cab'), ask('transit')]);
    const hub = (mode: 'train' | 'flight') => ({ available: hubs[mode].pairs.length > 0, reason: hubs[mode].reason });
    return { walk: ground ? { available: true } : noRoad, cab, transit, train: hub('train'), flight: hub('flight') };
  }

  // --- Building segments -------------------------------------------------

  private async direct(
    mode: Exclude<Mode, 'train' | 'flight'>,
    query: GroundQuery,
    decision: PlannedSegment['decision'],
    runs: (mode: 'cab' | 'transit') => boolean,
  ): Promise<PlannedSegment[] | undefined> {
    const offers = mode === 'walk' ? [walk(query)] : await this.ctx.providers[mode].search(query);
    const offer = offers.find((o) => this.fits(o, query));
    if (!offer) return undefined;
    const other = mode === 'transit' && runs('cab') ? await this.cabInstead(offer, query)
      : mode === 'cab' && runs('transit') ? await this.transitInstead(query) : undefined;
    return [{ offer, decision, ...(other ? { alternative: other } : {}) }];
  }

  private fits(offer: Offer, query: GroundQuery): boolean {
    return (
      !this.ctx.avoid.has(offer.serviceKey) &&
      ms(offer.departAt) >= ms(query.departAfter) &&
      (!query.arriveBy || ms(offer.arriveAt) <= ms(query.arriveBy))
    );
  }

  /** A cab the traveller can swap in without disturbing the rest of the trip, so it must not arrive later. */
  private async cabInstead(transit: Offer, query: GroundQuery): Promise<PlannedSegment['alternative']> {
    // Transit is the choice, so a cab service that fails here must not fail the plan.
    const offers = await this.ctx.providers.cab.search(query).catch(() => []);
    const offer = offers.find((o) => this.fits(o, query) && (query.arriveBy || ms(o.arriveAt) <= ms(transit.arriveAt)));
    return offer && { offer, decision: { ruleId: 'traveller-choice', reason: 'You chose a cab instead of public transit.' } };
  }

  /** Transit in place of a cab. With no set arrival time it can be the first service of the morning. */
  private async transitInstead(query: GroundQuery): Promise<PlannedSegment['alternative']> {
    const offers = await this.ctx.providers.transit.search(query).catch(() => []);
    const offer = offers.find((o) => this.fits(o, query));
    return offer && { offer, decision: { ruleId: 'traveller-choice', reason: 'You chose public transit instead of a cab.' } };
  }

  /**
   * Connector to a hub, the train or flight itself, then a connector to the
   * door. One plan for a train, up to three for flights, or none.
   */
  private async viaHubs(
    mode: 'train' | 'flight',
    pairs: HubPair[],
    from: Place,
    to: Place,
    { departAfter, arriveBy: deadline, flightFrom = departAfter }: StartWindow,
    decision: PlannedSegment['decision'],
    nonstop = false,
  ): Promise<{ options: PlannedOption[]; listed?: Offer[] }> {
    // A bare city name starts or ends at the hub itself.
    const connect = async (a: Place, b: Place, window: TimeWindow): Promise<LegResult> =>
      (a.kind === 'city' || b.kind === 'city' ? { segments: [] } : this.plan(a, b, window, 'connector'));

    // With a set arrival time, work back to the latest landing that still makes it.
    const latestLanding = new Map<string, number>();
    if (deadline) {
      const target = addMinutes(deadline, -this.ctx.buffers.deadlineCushionMin);
      for (const pair of pairs) {
        if (latestLanding.has(pair.to.code!)) continue;
        const leg = await connect(pair.to, to, { departAfter, arriveBy: target });
        if ('segments' in leg) latestLanding.set(pair.to.code!, ms(leg.segments[0]?.offer.departAt ?? target) - pair.exitMin * MINUTE);
      }
      pairs = pairs.filter((p) => latestLanding.has(p.to.code!));
    }

    // How soon could the traveller be at each departure hub?
    const access = new Map<string, PlannedSegment[]>();
    for (const hub of new Map(pairs.map((p) => [p.from.code!, p.from])).values()) {
      const leg = await connect(from, hub, { departAfter });
      if ('segments' in leg) access.set(hub.code!, leg.segments.map(withoutLaterAlternative));
    }

    let candidates: { offer: Offer; pair: HubPair; usd: number; score: number }[] = [];
    const reachable = pairs.flatMap((pair) => {
      const reach = access.get(pair.from.code!);
      return reach ? [{ pair, ready: later(addMinutes(reach.at(-1)?.offer.arriveAt ?? departAfter, pair.boardingMin), flightFrom) }] : [];
    });
    if (!reachable.length) return { options: [] };
    const soonest = iso(Math.min(...reachable.map((r) => ms(r.ready))));
    const search = (after: string, effort = this.ctx.effort) => (mode === 'flight'
      ? this.ctx.providers.flight.search({ pairs: reachable.map((r) => r.pair), departAfter: after, ...(this.ctx.bags ? { bags: this.ctx.bags } : {}), ...(this.ctx.travellers ? { travellers: this.ctx.travellers } : {}), ...(this.ctx.cabin ? { cabin: this.ctx.cabin } : {}), ...(effort ? { effort } : {}), ...(this.ctx.background ? { background: true } : {}) })
      : this.ctx.providers.train.search({ ...reachable[0]!.pair, departAfter: after }));
    const inTime = (o: Offer) => ms(o.arriveAt) <= (latestLanding.get(o.to.code!) ?? Infinity);
    const offers = deadline ? await searchBack(mode, reachable.map((r) => r.pair), latestLanding, soonest, search, inTime) : await search(soonest);
    for (const offer of offers) {
      const match = reachable.find((r) => r.pair.from.code === offer.from.code && r.pair.to.code === offer.to.code);
      if (!match || this.ctx.avoid.has(offer.serviceKey) || ms(offer.departAt) < ms(match.ready)) continue;
      if (mode === 'flight' && this.ctx.only && offer.serviceKey !== this.ctx.only) continue;
      if (!inTime(offer) || (nonstop && (offer.flights?.length ?? 1) > 1)) continue;
      candidates.push({ offer, pair: match.pair, usd: this.usd(offer), score: this.score(offer, match.pair, from, to, departAfter, deadline) });
    }
    candidates.sort((a, b) => a.score - b.score || a.offer.offerId.localeCompare(b.offer.offerId));

    const build = async ({ offer, pair }: (typeof candidates)[number]): Promise<PlannedSegment[] | undefined> => {
      const egress = await connect(pair.to, to, { departAfter: addMinutes(offer.arriveAt, pair.exitMin) });
      if (!('segments' in egress)) return undefined;
      let rides = egress.segments;
      if (deadline) {
        if (rides.length && ms(rides.at(-1)!.offer.arriveAt) > ms(deadline)) return undefined;
        rides = rides.map(({ alternative, ...s }) => (alternative && ms(alternative.offer.arriveAt) <= ms(deadline) ? { ...s, alternative } : s));
      }

      // Leave as late as still makes the check-in time, rather than wait at the hub.
      const arriveBy = addMinutes(offer.departAt, -pair.boardingMin);
      const justInTime = await connect(from, pair.from, { departAfter, arriveBy });
      const toHub = 'segments' in justInTime ? justInTime.segments : access.get(pair.from.code!)!;
      return [...toHub.map(withoutLongWait), { offer, decision }, ...rides];
    };

    // Asked for once at most, when nothing found so far leaves after a flight on offer.
    let nextDay: Promise<Offer[]> | undefined;
    const backupFor = async (missed: Offer): Promise<PlannedBackup | undefined> => {
      const after = ms(missed.departAt) + BACKUP_AFTER_MIN * MINUTE;
      const leavingLater = (found: Offer[]) => found
        .filter((o) => o.from.code === missed.from.code && ms(o.departAt) >= after && !this.ctx.avoid.has(o.serviceKey))
        .sort((a, b) => ms(a.arriveAt) - ms(b.arriveAt));
      let choices = leavingLater(offers);
      // Another day is another search, which the first flights do not wait for.
      if (!choices.length && this.ctx.effort !== 'first') {
        const zone = missed.from.timeZone;
        const tomorrow = localDate(iso(ms(atLocal(localDate(missed.departAt, zone), '12:00', zone)) + 1440 * MINUTE), zone);
        nextDay ??= search(atLocal(tomorrow, '00:00', zone), 'few').catch(() => []);
        choices = leavingLater(await nextDay);
      }
      const offer = choices[0];
      const pair = offer && reachable.find((r) => r.pair.from.code === offer.from.code && r.pair.to.code === offer.to.code)?.pair;
      if (!pair) return undefined;
      const egress = await connect(pair.to, to, { departAfter: addMinutes(offer.arriveAt, pair.exitMin) });
      return 'segments' in egress ? { offer, arriveAt: egress.segments.at(-1)?.offer.arriveAt ?? offer.arriveAt } : undefined;
    };

    const built = new Map<string, PlannedSegment[]>();
    for (let failures = 0; failures < MAX_ATTEMPTS;) {
      const picks = mode === 'flight' ? chooseFlights(candidates) : candidates.slice(0, 1).map((candidate) => ({ candidate, labels: [] }));
      const missing = picks.find(({ candidate }) => !built.has(candidate.offer.offerId))?.candidate;
      if (!missing) {
        const options: PlannedOption[] = [];
        for (const { candidate, labels } of picks) {
          const backup = mode === 'flight' && this.ctx.backups !== false ? await backupFor(candidate.offer) : undefined;
          options.push({ labels, segments: built.get(candidate.offer.offerId)!, ...(backup ? { backup } : {}) });
        }
        return { options, ...(mode === 'flight' ? { listed: listFlights(candidates).map((c) => c.offer) } : {}) };
      }
      const segments = await build(missing);
      if (segments) {
        built.set(missing.offer.offerId, segments);
      } else {
        // Nobody can finish the trip from there, so pick again without it.
        candidates = candidates.filter((c) => c !== missing);
        failures++;
      }
    }
    return { options: [] };
  }

  /** For one traveller, so that it can be weighed against an hour of their time. */
  private usd(offer: Offer): number {
    return convert(offer.fare, 'USD', this.ctx.rates).amountMinor / 10 ** decimalsOf('USD') / seatsOf(this.ctx.travellers ?? ONE_ADULT);
  }

  /** Lower is better: fare, plus the value of arriving sooner (or of leaving later, when the arrival time is set), plus the cost of reaching the hubs, changing planes and separate tickets. */
  private score(offer: Offer, pair: HubPair, from: Place, to: Place, start: string, deadline?: string): number {
    const time = deadline ? ms(deadline) - (ms(offer.departAt) - pair.boardingMin * MINUTE) : ms(offer.arriveAt) + pair.exitMin * MINUTE - ms(start);
    const hours = time / (60 * MINUTE);
    const connectorKm = distanceKm(from, pair.from) + distanceKm(pair.to, to);
    const separate = (offer.flights ?? []).filter((_, i) => separateAt(offer, i)).length;
    return this.usd(offer) + hours * (this.ctx.usdPerHour ?? USD_PER_HOUR) + connectorKm * USD_PER_CONNECTOR_KM + ((offer.flights?.length ?? 1) - 1) * USD_PER_STOP + separate * USD_PER_SEPARATE_TICKET;
  }
}

/** Looks for departures that arrive in time, from the last possible day backwards, because providers only search forwards. */
async function searchBack(
  mode: 'train' | 'flight', pairs: HubPair[], latestLanding: ReadonlyMap<string, number>, soonest: string,
  search: (departAfter: string) => Promise<Offer[]>, inTime: (offer: Offer) => boolean,
): Promise<Offer[]> {
  const latest = Math.max(...pairs.map((p) => latestLanding.get(p.to.code!)!));
  const found = new Map<string, Offer>();
  const look = async (from: number) => {
    for (const offer of await search(iso(Math.max(from, ms(soonest))))) found.set(offer.offerId, offer);
    return [...found.values()].filter(inTime).length;
  };
  const HOUR = 60 * MINUTE;
  if (mode === 'train') {
    const [sample] = await search(soonest);
    if (!sample) return [];
    const leave = latest - minutesBetween(sample.departAt, sample.arriveAt) * MINUTE;
    // A night without trains can fall just before the time to arrive.
    for (const hours of [3, 8, 14]) if ((await look(leave - hours * HOUR)) || leave - hours * HOUR < ms(soonest)) break;
    return [...found.values()];
  }
  const { from, to } = pairs[0]!;
  const lastDay = localDate(iso(latest - (distanceKm(from, to) / FASTEST_FLIGHT_KMH) * HOUR), from.timeZone);
  for (let back = 0; back < 3; back++) {
    const midnight = ms(atLocal(lastDay, '00:00', from.timeZone)) - back * 24 * HOUR;
    if ((await look(midnight)) >= ENOUGH_FLIGHTS || midnight <= ms(soonest)) break;
  }
  return [...found.values()];
}

/** Without the other way to make this hop, where it means hours of waiting. */
function withoutLongWait({ alternative, ...segment }: PlannedSegment): PlannedSegment {
  return alternative && minutesBetween(alternative.offer.arriveAt, segment.offer.arriveAt) <= LONGEST_EXTRA_WAIT_MIN ? { ...segment, alternative } : segment;
}

const later = (a: string, b: string) => (ms(a) < ms(b) ? b : a);

/** The train or flight is picked to follow the segment itself, so a later alternative could miss it. */
function withoutLaterAlternative({ alternative, ...segment }: PlannedSegment): PlannedSegment {
  return alternative && ms(alternative.offer.arriveAt) <= ms(segment.offer.arriveAt) ? { ...segment, alternative } : segment;
}

const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

function walk({ from, to, roadKm, departAfter, arriveBy }: GroundQuery): Offer {
  const durationMs = Math.max(1, Math.round((roadKm / WALK_KMH) * 60)) * MINUTE;
  const departs = arriveBy ? Math.max(ms(departAfter), ms(arriveBy) - durationMs) : ms(departAfter);
  const key = `walk:${from.lat},${from.lon}:${to.lat},${to.lon}@${iso(departs)}`;
  return {
    offerId: key, provider: 'none', mode: 'walk', serviceKey: key, serviceName: 'Walk', from, to,
    departAt: iso(departs), arriveAt: iso(departs + durationMs), distanceKm: roadKm,
    fare: { amountMinor: 0, currency: 'USD' }, quote: { kind: 'tariff', note: 'Walking is free.' },
  };
}
