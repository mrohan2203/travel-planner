/** Looks up the price of a flight again just before it is booked, because the plan can be hours old by then. */
import { recheckedOn, usesFoundPrice } from '../../../shared/cost.ts';
import { partyOf } from '../../../shared/party.ts';
import type { Booking, Offer, PriceCheck, Segment } from '../../../shared/types.ts';
import { convert } from '../util/money.ts';
import { segmentsOf } from './bookingAgent.ts';
import { bookingLinks } from './bookingLinks.ts';
import { withFees } from './fees.ts';
import { changeFlight } from './sellers.ts';

/** A second look this soon would only load the source. */
const AGAIN_AFTER_MS = 60_000;

/** The flight to look up. Undefined when its price did not come from a live source, or it was checked a moment ago. */
export function flightToCheck(booking: Booking, segmentId: string, now = Date.now()): Segment | undefined {
  const record = booking.segments.find((r) => r.segmentId === segmentId);
  const segment = segmentsOf(booking.itinerary).find((s) => s.id === segmentId);
  if (!segment || record?.status !== 'to_book' || !recheckedOn(segment)) return undefined;
  const { priceCheck: last } = record;
  return last && last.result !== 'failed' && now - Date.parse(last.at) < AGAIN_AFTER_MS ? undefined : segment;
}

/** Records what was found, and moves the trip over to the new price. `found` is from the site the flight is booked on. */
export function recordPriceCheck(booking: Booking, segmentId: string, found: Pick<Offer, 'fare' | 'quote' | 'link'> | undefined | 'failed'): void {
  const record = booking.segments.find((r) => r.segmentId === segmentId);
  const segment = segmentsOf(booking.itinerary).find((s) => s.id === segmentId);
  // The traveller may have booked it while the source was answering.
  if (!record || !segment || record.status !== 'to_book') return;
  const at = new Date().toISOString();
  if (!found || found === 'failed') {
    record.priceCheck = { at, result: found ? 'failed' : 'missing' };
    return;
  }
  const { currency, cardFeePercent } = booking.itinerary.request;
  const { fare, quote, link } = found;
  const was = segment.fareInDisplayCurrency;
  const seller = usesFoundPrice(segment) ? 0 : 1;
  const fareInDisplayCurrency = convert(fare, currency, booking.itinerary.rates);
  booking.itinerary = changeFlight(booking.itinerary, segment.offerId, ({ sellers, ...s }) => withFees({
    ...s, fare, quote, fareInDisplayCurrency, ...(link ? { link } : {}),
    ...(sellers ? { sellers: sellers.map((x, i) => (i === seller ? { ...x, fare, quote, fareInDisplayCurrency } : x)) } : {}),
  }, cardFeePercent));
  const fresh = segmentsOf(booking.itinerary).find((s) => s.id === segmentId)!;
  record.links = bookingLinks(fresh, { party: partyOf(booking.itinerary.request) });
  const result: PriceCheck['result'] = was.amountMinor === fareInDisplayCurrency.amountMinor ? 'same' : 'changed';
  record.priceCheck = { at, result, ...(result === 'changed' ? { was } : {}) };
}
