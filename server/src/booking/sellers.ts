/**
 * Compares what each site charges for one flight: the source that found it, and
 * the airline. The total follows whichever site the traveller will book on. A
 * price that nobody checked stays marked as not checked.
 */
import { partyOf } from '../../../shared/party.ts';
import type { FlightLabel, Itinerary, Journey, Money, Segment, SellerPrice } from '../../../shared/types.ts';
import { reassemble, withJourneys } from '../planner/journeys.ts';
import type { AirlinePrice, AirlinePriceSource } from '../providers/live/airlinePrices.ts';
import { convert } from '../util/money.ts';
import { costOf } from '../../../shared/cost.ts';
import { bookingLinks } from './bookingLinks.ts';
import { withFees } from './fees.ts';

export const flightsIn = (itinerary: Itinerary): Segment[] => {
  const all = itinerary.journeys.flatMap((j) => [...j.segments, ...(j.flightOptions ?? []).flatMap((o) => o.segments)]);
  return [...new Map(all.filter((s) => s.mode === 'flight').map((s) => [s.offerId, s])).values()];
};

/** The airline whose own site can sell this flight. Undefined when the trip mixes airlines that do not sell each other's flights. */
export const airlineSite = (flight: Segment) => bookingLinks(flight).find((l) => l.airline)?.site;

/** Changes one flight wherever it appears, then works out the totals again. */
export function changeFlight(itinerary: Itinerary, offerId: string, change: (flight: Segment) => Segment): Itinerary {
  const update = (segments: Segment[]) => segments.map((s) => (s.mode === 'flight' && s.offerId === offerId ? change(s) : s));
  const journeys = itinerary.journeys.map((journey): Journey => {
    const flightOptions = journey.flightOptions?.map((o) => ({ ...o, segments: update(o.segments) }));
    return reassemble({ ...journey, segments: update(journey.segments), ...(flightOptions ? { flightOptions: relabel(flightOptions) } : {}) }, itinerary.request);
  });
  return withJourneys(itinerary, journeys);
}

/** An airline's price can change which flight is the cheapest. */
function relabel(options: NonNullable<Journey['flightOptions']>): NonNullable<Journey['flightOptions']> {
  if (!options.some((o) => o.labels.includes('cheapest'))) return options;
  const flightOf = (o: (typeof options)[number]) => o.segments.find((s) => s.mode === 'flight')!;
  const onSale = options.filter((o) => flightOf(o).quote.kind !== 'estimate');
  const priced = onSale.length ? onSale : options;
  const cost = (o: (typeof options)[number]) => costOf(flightOf(o)).amountMinor;
  const lowest = Math.min(...priced.map(cost));
  return options.map((o) => {
    const rest = o.labels.filter((l) => l !== 'cheapest');
    const cheapest: FlightLabel[] = priced.includes(o) && cost(o) === lowest ? ['cheapest'] : [];
    return { ...o, labels: [...cheapest, ...rest] };
  });
}

/** The price that was found with the flight, whatever has been compared with it since. */
const foundPrice = (s: Segment): SellerPrice =>
  s.sellers?.[0] ?? { site: s.provider, fare: s.fare, fareInDisplayCurrency: s.fareInDisplayCurrency, quote: s.quote };

/** Puts the price of the site the flight will be booked on into the itinerary. */
function priced(s: Segment, sellers: SellerPrice[], cardFeePercent?: number, soldBy = s.soldBy): Segment {
  const next: Segment = { ...s, sellers, soldBy };
  const { fare, fareInDisplayCurrency, quote } = sellers.find((x) => x.site === (soldBy ?? bookingLinks(next)[0]?.site)) ?? sellers[0]!;
  return withFees({ ...next, fare, fareInDisplayCurrency, quote }, cardFeePercent);
}

/** Null takes the airline's price away again. */
export function setAirlinePrice(itinerary: Itinerary, offerId: string, price: AirlinePrice | null): Itinerary {
  return changeFlight(itinerary, offerId, ({ airlineCheck: _old, ...s }) => priced(
    s, [foundPrice(s), ...(price ? [{ ...price, fareInDisplayCurrency: convert(price.fare, itinerary.request.currency, itinerary.rates) }] : [])],
    itinerary.request.cardFeePercent,
  ));
}

export const chooseSeller = (itinerary: Itinerary, offerId: string, site: string): Itinerary =>
  changeFlight(itinerary, offerId, (s) => priced(s, s.sellers ?? [foundPrice(s)], itinerary.request.cardFeePercent, site));

export const enteredPrice = (site: string, fare: Money): AirlinePrice => ({ site, fare, quote: { kind: 'entered', note: `The price you saw on ${site}'s site.` } });

/** Asks for the airline's price of every flight on offer that has none. Returns changes, because the itinerary may move on meanwhile. */
export async function checkAirlinePrices(itinerary: Itinerary, source: AirlinePriceSource): Promise<((current: Itinerary) => Itinerary)[]> {
  const unchecked = flightsIn(itinerary).filter((s) => !s.airlineCheck && !s.sellers?.[1]);
  return Promise.all(unchecked.map(async (flight) => {
    const { offerId } = flight;
    const note = (text: string) => (current: Itinerary) => changeFlight(current, offerId, (s) => (s.sellers?.[1] ? s : { ...s, airlineCheck: text }));
    try {
      const price = await source.check(flight, partyOf(itinerary.request));
      if (!price) return note('No airline price was found for exactly these flights.');
      // A price the traveller typed in the meantime stays.
      return (current: Itinerary) => (flightsIn(current).find((s) => s.offerId === offerId)?.sellers?.[1] ? current : setAirlinePrice(current, offerId, price));
    } catch (error) {
      console.error(`An airline price could not be checked. ${(error as Error).message}`);
      return note(`The airline's price could not be checked. ${(error as Error).message}`);
    }
  }));
}
