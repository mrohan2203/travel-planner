/** Who is travelling, used by the API and the web app. */
import type { Travellers, TripRequest } from './types.ts';

export const ONE_ADULT: Travellers = { adults: 1, children: 0, infants: 0 };
/** Most airline sites and Kiwi.com sell at most this many seats at once. */
export const MAX_SEATS = 9;
/** Kiwi.com takes no more. */
export const MAX_INFANTS = 4;

/** Trips planned before there was a choice are for one adult. */
export const partyOf = (request: Pick<TripRequest, 'travellers'>): Travellers => request.travellers ?? ONE_ADULT;
/** Infants fly on an adult's lap. */
export const seatsOf = ({ adults, children }: Travellers): number => adults + children;
export const peopleIn = (party: Travellers): number => seatsOf(party) + party.infants;

/** What is wrong with a party. Undefined when nothing is. */
export function partyProblem(party: Travellers): string | undefined {
  if (seatsOf(party) > MAX_SEATS) return `Choose at most ${MAX_SEATS} adults and children.`;
  if (party.infants > MAX_INFANTS) return `Choose at most ${MAX_INFANTS} infants.`;
  if (party.infants > party.adults) return 'Each infant needs an adult to sit with.';
  return undefined;
}

const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
/** Such as "2 adults, 1 child". */
export const partyText = ({ adults, children, infants }: Travellers): string =>
  [...count(adults, 'adult', 'adults'), ...count(children, 'child', 'children'), ...count(infants, 'infant', 'infants')].join(', ');
