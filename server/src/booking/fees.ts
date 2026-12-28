/** Costs on top of each fare: the traveller's card fee for foreign currency, and what they enter for seats or bags. */
import type { Fee, Itinerary, Journey, PricedOffer, Segment } from '../../../shared/types.ts';
import { reassemble, withJourneys } from '../planner/journeys.ts';
import { money } from '../util/money.ts';
import { changeFlight } from './sellers.ts';

/** Works out the card fee again, which depends on the fare, and keeps what the traveller entered. */
export function withFees<T extends PricedOffer>(offer: T, cardFeePercent = 0): T {
  const { fees: old, ...rest } = offer;
  const paid = offer.fareInDisplayCurrency;
  const card = offer.fare.currency === paid.currency ? 0 : Math.round((paid.amountMinor * cardFeePercent) / 100);
  const fees: Fee[] = [
    ...(card > 0 ? [{ kind: 'card' as const, amount: { ...paid, amountMinor: card } }] : []),
    ...(old ?? []).filter((f) => f.kind !== 'card'),
  ];
  return { ...rest, ...(fees.length ? { fees } : {}) } as T;
}

export function setCardFee(itinerary: Itinerary, cardFeePercent: number): Itinerary {
  const request = { ...itinerary.request, cardFeePercent };
  const update = (segments: Segment[]) => segments.map((s): Segment => ({
    ...withFees(s, cardFeePercent), ...(s.alternative ? { alternative: withFees(s.alternative, cardFeePercent) } : {}),
  }));
  const journeys = itinerary.journeys.map((j): Journey => reassemble({
    ...j, segments: update(j.segments),
    ...(j.flightOptions ? { flightOptions: j.flightOptions.map((o) => ({ ...o, segments: update(o.segments) })) } : {}),
  }, request));
  return withJourneys({ ...itinerary, request }, journeys);
}

/** `amount` is in the display currency. Null takes it away. */
export const setEnteredFee = (itinerary: Itinerary, offerId: string, amount: number | null): Itinerary =>
  changeFlight(itinerary, offerId, ({ fees = [], ...s }) => {
    const entered: Fee[] = amount ? [{ kind: 'entered', amount: money(amount, itinerary.request.currency) }] : [];
    return { ...s, fees: [...fees.filter((f) => f.kind !== 'entered'), ...entered] };
  });
