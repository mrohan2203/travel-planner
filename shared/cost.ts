/** What a part of the trip costs in all, used by the API and the web app. */
import type { Money, PricedOffer, Segment } from './types.ts';

type Costed = Pick<PricedOffer, 'fareInDisplayCurrency' | 'fees'>;

export const costOf = ({ fareInDisplayCurrency: fare, fees = [] }: Costed): Money =>
  ({ currency: fare.currency, amountMinor: fees.reduce((total, f) => total + f.amount.amountMinor, fare.amountMinor) });

/** True when a flight is booked at the price a live source found it at, so that the source can be asked again. */
export const usesFoundPrice = ({ mode, quote, fare, sellers }: Segment): boolean =>
  mode === 'flight' && quote.kind === 'live' && (!sellers || (sellers[0]!.fare.amountMinor === fare.amountMinor && sellers[0]!.fare.currency === fare.currency));

/** The site whose price a flight is booked at, when the app can look that price up again. */
export function recheckedOn(segment: Segment): string | undefined {
  if (usesFoundPrice(segment)) return segment.provider;
  const airline = segment.sellers?.[1];
  return segment.mode === 'flight' && airline?.quote.kind === 'live' && segment.quote.note === airline.quote.note ? airline.site : undefined;
}

/** Door-to-door time and cost of a list of segments. */
export const wholeTrip = (segments: Segment[]): { minutes: number; money: Money } => ({
  minutes: Math.round((Date.parse(segments.at(-1)!.arriveAt) - Date.parse(segments[0]!.departAt)) / 60_000),
  money: { currency: segments[0]!.fareInDisplayCurrency.currency, amountMinor: segments.reduce((total, s) => total + costOf(s).amountMinor, 0) },
});
