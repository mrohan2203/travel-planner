/** What a trip was asked to be, in words and as a list of its parts. Used by the API and the web app. */
import type { Cabin, Direction, Journey, TripLeg, TripPoint, TripRequest } from './types.ts';

/** Journeys in a multi-city trip. Each one is a search of its own. */
export const MAX_LEGS = 4;

export const CABINS: Record<Cabin, string> = { economy: 'Economy', premium: 'Premium economy', business: 'Business', first: 'First' };
export const cabinOf = ({ cabin }: Pick<TripRequest, 'cabin'>): Cabin => cabin ?? 'economy';

type Asked = Pick<TripRequest, 'origin' | 'destination' | 'departDate' | 'returnDate' | 'more'>;

/** Each journey that was asked for, in order. The way back is one too. */
export const legsOf = ({ origin, destination, departDate, returnDate, more = [] }: Asked): TripLeg[] => [
  { origin, destination, departDate },
  ...(returnDate ? [{ origin: destination, destination: origin, departDate: returnDate }] : []),
  ...more,
];

/** The `earliestTime` of a search for the whole day, which is what the form asks for. */
export const ANY_TIME = '00:00';

/** The same text for two searches that ask for the same trip. */
export const tripKey = (r: TripRequest): string => {
  const { tripType, earliestTime, arriveBy, travellers, bags, currency } = r;
  const place = (p: TripPoint) => [p.lat, p.lon, p.city];
  // The parts that came later are added only where they are used, so that searches saved before them still match.
  return JSON.stringify([
    ...place(r.origin), ...place(r.destination), tripType, r.departDate, r.returnDate, earliestTime, arriveBy, travellers, bags, currency,
    ...(r.cabin && r.cabin !== 'economy' ? [r.cabin] : []), ...(r.more ? [r.more.map((leg) => [...place(leg.origin), ...place(leg.destination), leg.departDate])] : []),
  ]);
};

export const lastDay = (request: Asked): string => legsOf(request).at(-1)!.departDate;

/** Where the trip goes, such as "Paris" or "Paris, Rome". */
export const goesTo = ({ destination, more = [] }: Pick<TripRequest, 'destination' | 'more'>): string =>
  [destination, ...more.map((leg) => leg.destination)].map((p) => p.label).join(', ');

export const legDirection = (index: number): Direction => (index === 0 ? 'outbound' : `leg-${index + 1}`);
/** The place of a multi-city journey after the first. Undefined for the other journeys. */
export const legNumber = (direction: Direction): number | undefined => (direction.startsWith('leg-') ? Number(direction.slice(4)) : undefined);

/** The day a journey was asked for. */
export const askedDay = (request: TripRequest, direction: Direction): string => {
  const leg = legNumber(direction);
  return leg ? request.more![leg - 2]!.departDate : direction === 'return' ? request.returnDate! : request.departDate;
};

/** What to call a journey beside the others of its trip. */
export const journeyName = (direction: Direction, request: Pick<TripRequest, 'tripType'>): string =>
  (request.tripType === 'multi-city' ? `Trip ${legNumber(direction) ?? 1}` : direction === 'return' ? 'Return' : 'Outbound');

/** Goes before the name of a part, where the trip has more than one journey. */
export const journeyPrefix = ({ direction }: Pick<Journey, 'direction'>, request: Pick<TripRequest, 'tripType'>): string =>
  (request.tripType === 'multi-city' ? `${journeyName(direction, request)}: ` : direction === 'return' ? 'Return: ' : '');
