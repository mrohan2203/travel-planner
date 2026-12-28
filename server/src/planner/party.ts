/** Prices rides and trains for everyone travelling. Flight sources price the whole party themselves. */
import { ONE_ADULT, peopleIn, seatsOf } from '../../../shared/party.ts';
import type { Offer, Travellers } from '../../../shared/types.ts';
import type { Providers } from '../providers/types.ts';

const SEATS_IN_CAB = 4;
export const cabsFor = (party: Travellers): number => Math.ceil(peopleIn(party) / SEATS_IN_CAB);

const times = (offer: Offer, n: number, note: string): Offer => ({
  ...offer, fare: { ...offer.fare, amountMinor: offer.fare.amountMinor * n }, quote: { ...offer.quote, note: `${offer.quote.note} ${note}` },
});

/** The same providers, with ground fares for the whole party. */
export function providersFor(providers: Providers, party: Travellers = ONE_ADULT): Providers {
  const [cabs, seats] = [cabsFor(party), seatsOf(party)];
  const wrap = <T extends { search(query: never): Promise<Offer[]> }>(provider: T, price: (offer: Offer) => Offer): T =>
    Object.assign(Object.create(provider) as T, { search: async (query: never) => (await provider.search(query)).map(price) });
  const perSeat = (offer: Offer) => (seats === 1 ? offer : times(offer, seats, `This is ${seats} adult fares. Child discounts are not included.`));
  return {
    ...providers,
    cab: wrap(providers.cab, (offer) => (cabs === 1 ? offer : {
      ...times(offer, cabs, `This is for ${cabs} cars.`), facts: [{ label: 'Cars', value: `${cabs}, for ${peopleIn(party)} people` }, ...(offer.facts ?? [])],
    })),
    transit: wrap(providers.transit, perSeat),
    train: wrap(providers.train, perSeat),
  };
}
