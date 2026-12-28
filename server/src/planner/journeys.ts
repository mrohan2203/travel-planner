/** Puts planned segments together into a journey, and changes it over to another flight or another way to make one hop. */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import type { BackupFlight, Direction, FlightOption, Itinerary, Journey, ListedFlight, Offer, Place, PricedOffer, Segment, TripRequest } from '../../../shared/types.ts';
import { costOf } from '../../../shared/cost.ts';
import { askedDay } from '../../../shared/trip.ts';
import { withFees } from '../booking/fees.ts';
import { rightsOf } from '../data/passengerRights.ts';
import { transitHoursAt } from '../data/tariffs.ts';
import { CITY_AIRPORT_KM } from '../data/world.ts';
import { distanceKm } from '../util/geo.ts';
import { convert, sum } from '../util/money.ts';
import { localDate, minutesBetween } from '../util/time.ts';
import { lateChecks } from './lateChecks.ts';
import { entryNote, stopChecks } from './stopChecks.ts';
import type { PlannedBackup, PlannedOption, PlannedSegment } from './legs.ts';

export const longDate = (date: string) => DateTime.fromISO(date).toFormat('cccc d LLLL', { locale: 'en-GB' });

type Rates = Record<string, number>;
/** What a journey was asked to do, whichever way it is made. */
type Ends = Pick<Journey, 'direction' | 'from' | 'to' | 'arriveBy'>;
const endsOf = ({ direction, from, to, arriveBy }: Journey): Ends => ({ direction, from, to, ...(arriveBy ? { arriveBy } : {}) });

/** The day a journey was asked to start. A trip that must arrive by a set time has none. */
export const startDate = (request: TripRequest, direction: Direction): string | undefined =>
  (direction === 'outbound' && request.arriveBy ? undefined : askedDay(request, direction));

/** An offer with everything the app shows beside it. */
export function priceOffer(offer: Offer, decision: Segment['decision'], { currency, bags, cardFeePercent }: TripRequest, rates: Rates): PricedOffer {
  return withFees({
    ...offer,
    durationMin: minutesBetween(offer.departAt, offer.arriveAt),
    fareInDisplayCurrency: convert(offer.fare, currency, rates),
    decision,
    ...(offer.mode === 'flight' ? {
      ...(bags && ((offer.bags?.checked ?? 0) < bags.checked || (offer.bags?.cabin ?? 0) < bags.cabin) ? { bagsMissing: true } : {}),
      ...(offer.flights && offer.flights.length > 1 ? { stops: stopChecks(offer) } : {}),
      ...entryNote(offer),
      rights: rightsOf(offer),
      transitHours: transitHoursAt(offer.to),
    } : {}),
  }, cardFeePercent);
}

export function buildJourney(
  ends: Ends,
  { segments: planned, flightOptions, listed, backup }: { segments: PlannedSegment[]; flightOptions?: PlannedOption[]; listed?: Offer[]; backup?: PlannedBackup },
  request: TripRequest, rates: Rates,
): Journey {
  const { currency } = request;
  const requestedDate = startDate(request, ends.direction);
  const priced = ({ offer, decision }: { offer: Offer; decision: Segment['decision'] }): PricedOffer => priceOffer(offer, decision, request, rates);
  // The flight keeps its ID whichever option is in use, because it is the same part of the trip.
  const flightId = randomUUID();
  const toSegments = (parts: PlannedSegment[]) => parts.map((p): Segment => ({
    ...priced(p), id: p.offer.mode === 'flight' ? flightId : randomUUID(), ...(p.alternative ? { alternative: priced(p.alternative) } : {}),
  }));
  const toBackup = (b?: PlannedBackup): { backup?: BackupFlight } => (b ? { backup: {
    serviceName: b.offer.serviceName, from: b.offer.from, departAt: b.offer.departAt, arriveAt: b.arriveAt,
    fareInDisplayCurrency: convert(b.offer.fare, currency, rates), quote: b.offer.quote,
  } } : {});
  const options = flightOptions?.map((o): FlightOption => ({ id: randomUUID(), labels: o.labels, segments: toSegments(o.segments), ...toBackup(o.backup) }));
  const flightList = listed?.map((offer): ListedFlight => ({
    ...offer, durationMin: minutesBetween(offer.departAt, offer.arriveAt), fareInDisplayCurrency: convert(offer.fare, currency, rates),
  }));
  const journey = { ...assemble(ends, options?.[0]?.segments ?? toSegments(planned), requestedDate, currency), ...(flightList?.length ? { flightList } : {}), ...toBackup(backup) };
  return options ? { ...journey, flightOptions: options, flightOptionId: options[0]!.id } : journey;
}

/** Works out everything that depends on the segments as a whole: waits, times, total and notices. */
function assemble(
  ends: Ends, parts: Segment[], requestedDate: string | undefined, currency: string,
): Journey {
  const segments = parts.map(({ before: _old, ...segment }, i): Segment => {
    const previous = parts[i - 1];
    const gap = previous ? minutesBetween(previous.arriveAt, segment.departAt) : 0;
    // A provider that breaks the chain must never reach the traveller as a valid itinerary.
    if (gap < 0) throw new Error(`${segment.offerId} departs before the previous segment arrives.`);
    return { ...segment, ...(previous && gap > 0 ? { before: { minutes: gap, label: gapLabel(previous, segment) } } : {}) };
  });
  const departAt = segments[0]!.departAt;
  const arriveAt = segments.at(-1)!.arriveAt;
  const actualDate = localDate(departAt, ends.from.timeZone);
  const setsOutBefore = requestedDate !== undefined && actualDate < requestedDate;
  return {
    ...ends, departAt, arriveAt,
    durationMin: minutesBetween(departAt, arriveAt),
    totalFare: sum(segments.map(costOf), currency),
    segments,
    lateChecks: lateChecks(segments, ends.arriveBy),
    notices: [
      ...(!requestedDate || actualDate === requestedDate ? [] : setsOutBefore ? [`Your flight leaves early on ${longDate(requestedDate)}, so you set out on ${longDate(actualDate)}.`] : [`Nothing suitable leaves on ${longDate(requestedDate)}, so this journey starts on ${longDate(actualDate)}.`]),
      ...farAirport(ends.from, segments[0]!.from, 'starts'), ...farAirport(ends.to, segments.at(-1)!.to, 'ends'),
    ],
  };
}

/** A town without its own airport uses one a long way off, and the ride there is not in the plan. */
function farAirport(city: Place, hub: Place, does: 'starts' | 'ends'): string[] {
  const km = Math.round(distanceKm(city, hub));
  return city.kind === 'city' && hub.kind === 'airport' && km > CITY_AIRPORT_KM
    ? [`${city.label} has no airport nearby that suits this trip, so it ${does} at ${hub.label}, ${km} km away. Enter a street address to add the ride.`] : [];
}

/** The same itinerary with one segment and its alternative changed over. Undefined when it has none. */
export function switchSegment(itinerary: Itinerary, segmentId: string): Itinerary | undefined {
  const { request } = itinerary;
  if (!itinerary.journeys.some((j) => j.segments.some((s) => s.id === segmentId && s.alternative))) return undefined;
  const journeys = itinerary.journeys.map((journey) => {
    if (!journey.segments.some((s) => s.id === segmentId)) return journey;
    const parts = journey.segments.map((s): Segment => {
      if (s.id !== segmentId) return s;
      const { id, alternative, switched, before: _old, ...current } = s;
      return { ...alternative!, id, alternative: current, switched: !switched };
    });
    return { ...journey, ...assemble(endsOf(journey), parts, startDate(request, journey.direction), request.currency) };
  });
  return withJourneys(itinerary, journeys);
}

/** Works out the totals and waits again after a segment has changed. */
export const reassemble = (journey: Journey, request: Itinerary['request']): Journey => ({
  ...journey,
  ...assemble(endsOf(journey), journey.segments, startDate(request, journey.direction), request.currency),
});

/** Bookings and their copies have no use for the flights that were not picked. */
export const withoutFlightLists = (itinerary: Itinerary): Itinerary =>
  ({ ...itinerary, journeys: itinerary.journeys.map(({ flightList: _list, ...journey }) => journey) });

/** Adds a flight that the traveller picked from the list, in place of the last one they picked, and changes the journey over to it. */
export function withPick(journey: Journey, picked: FlightOption, request: TripRequest): Journey {
  const flightId = journey.segments.find((s) => s.mode === 'flight')?.id;
  const option: FlightOption = { ...picked, labels: ['your-pick'], segments: picked.segments.map((s) => (s.mode === 'flight' && flightId ? { ...s, id: flightId } : s)) };
  const keys = new Set(option.segments.map((s) => s.offerId));
  // A journey with one flight has no options, so that one becomes the first.
  const before: FlightOption[] = journey.flightOptions ?? [{ id: randomUUID(), labels: ['good-balance'], segments: journey.segments, ...(journey.backup ? { backup: journey.backup } : {}) }];
  // The same flight with other bags takes the place of the one on offer.
  const others = before.filter((o) => !o.labels.includes('your-pick') && !o.segments.some((s) => s.mode === 'flight' && keys.has(s.offerId)));
  return withFlight({ ...journey, flightOptions: [...others, option] }, option, startDate(request, journey.direction));
}

export const withJourneys = (itinerary: Itinerary, journeys: Journey[]): Itinerary =>
  ({ ...itinerary, journeys, totalFare: sum(journeys.map((j) => j.totalFare), itinerary.request.currency) });

/** A journey changed over to one of its other flights, with nothing switched yet. */
export function withFlight(journey: Journey, option: FlightOption, requestedDate: string | undefined): Journey {
  const { backup: _old, ...rest } = journey;
  return {
    ...rest, ...assemble(endsOf(journey), option.segments, requestedDate, journey.totalFare.currency),
    flightOptionId: option.id, ...(option.backup ? { backup: option.backup } : {}),
  };
}

/** The same itinerary on another of the flights offered, keeping the traveller's cabs. Undefined when there is no such option. */
export function chooseFlight(itinerary: Itinerary, optionId: string): Itinerary | undefined {
  const { request } = itinerary;
  let found = false;
  const journeys = itinerary.journeys.map((journey) => {
    const option = journey.flightOptions?.find((o) => o.id === optionId);
    if (!option) return journey;
    found = true;
    if (option.id === journey.flightOptionId) return journey;
    return withFlight(journey, option, startDate(request, journey.direction));
  });
  return found ? repeatSwitches(itinerary, withJourneys(itinerary, journeys)) : undefined;
}

/**
 * Chooses the traveller's flights again on a new plan. When a flight is gone,
 * the one offered for the same reason takes its place.
 */
export function repeatFlights(earlier: Itinerary, next: Itinerary): Itinerary {
  let result = next;
  for (const journey of earlier.journeys) {
    const flight = journey.segments.find((s) => s.mode === 'flight');
    const options = result.journeys.find((j) => j.direction === journey.direction)?.flightOptions;
    if (!flight || !options) continue;
    const position = journey.flightOptions?.findIndex((o) => o.id === journey.flightOptionId) ?? -1;
    const label = position > 0 ? journey.flightOptions![position]!.labels[0] : undefined;
    const match = options.find((o) => o.segments.some((s) => s.serviceKey === flight.serviceKey))
      ?? options.find((o) => label !== undefined && o.labels.includes(label));
    if (match) result = chooseFlight(result, match.id) ?? result;
  }
  return result;
}

/** Makes the traveller's earlier switches again on a new plan, where the same hop still offers one. */
export function repeatSwitches(earlier: Itinerary, next: Itinerary): Itinerary {
  let result = next;
  for (const journey of earlier.journeys) {
    for (const old of journey.segments.filter((s) => s.switched)) {
      const match = result.journeys.find((j) => j.direction === journey.direction)?.segments
        .find((s) => s.alternative?.mode === old.mode && !s.switched && (sameEnd(s.from, old.from) || sameEnd(s.to, old.to)));
      if (match) result = switchSegment(result, match.id) ?? result;
    }
  }
  return result;
}

const sameEnd = (a: Place, b: Place) => a.kind !== 'station' && a.lat === b.lat && a.lon === b.lon;

function gapLabel(previous: { mode: string; from: Place; to: Place }, next: { mode: string }): string {
  if (next.mode === 'flight') return 'Bag drop, security and boarding';
  if (next.mode === 'train') return 'Find your platform and board';
  if (previous.mode === 'flight') {
    return previous.from.countryCode === previous.to.countryCode
      ? 'Collect bags and leave the airport'
      : 'Passport control, bags and customs';
  }
  return 'Leave the station';
}
