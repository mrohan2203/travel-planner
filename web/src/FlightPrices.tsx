import type { Money, Segment, SellerPrice } from '../../shared/types.ts';
import { formatMoney, QUOTE_LABEL } from './format.ts';

export interface FlightPriceActions {
  /** True while the airlines' own prices are being looked up. */
  checking: boolean;
  onSeller: (offerId: string, site: string) => void;
}

const foundPrice = (s: Segment): SellerPrice =>
  s.sellers?.[0] ?? { site: s.provider, fare: s.fare, fareInDisplayCurrency: s.fareInDisplayCurrency, quote: s.quote };
const nameOf = ({ site, quote }: SellerPrice) => (quote.kind === 'estimate' ? 'Our estimate' : site);

/** The airline's price in one line, for the cards that sit side by side. */
export function AirlineLine({ flight, checking }: { flight: Segment; checking: boolean }) {
  const price = flight.sellers?.[1];
  const found = foundPrice(flight);
  if (price) {
    return (
      <p className="choice-airline">
        <span>{nameOf(found)} <b>{formatMoney(found.fareInDisplayCurrency)}</b></span>
        <span>{price.site} <b>{formatMoney(price.fareInDisplayCurrency)}</b></span>
      </p>
    );
  }
  return checking && !flight.airlineCheck ? <p className="choice-airline"><span>Checking the airline’s price…</span></p> : null;
}

function difference(found: SellerPrice, airline: SellerPrice): string {
  const [a, b] = [found.fareInDisplayCurrency, airline.fareInDisplayCurrency];
  const gap: Money = { ...a, amountMinor: Math.abs(a.amountMinor - b.amountMinor) };
  const about = found.fare.currency !== airline.fare.currency ? 'about ' : '';
  const other = found.quote.kind === 'estimate' ? 'our estimate' : found.site;
  if (!gap.amountMinor) return `${airline.site} and ${other} show the same price.`;
  if (found.quote.kind === 'estimate') return `${airline.site} is ${about}${formatMoney(gap)} ${b.amountMinor < a.amountMinor ? 'below' : 'above'} ${other}.`;
  return b.amountMinor < a.amountMinor ? `${airline.site} is ${about}${formatMoney(gap)} cheaper.` : `${other} is ${about}${formatMoney(gap)} cheaper.`;
}

/** The two prices known for the selected flight, and which one the total uses. Only when the airline's own was found. */
export function FlightPrices({ flight, actions, busy }: { flight: Segment; actions: FlightPriceActions; busy?: boolean }) {
  const found = foundPrice(flight);
  const price = flight.sellers?.[1];
  if (!price) return null;
  const using = flight.quote.note === price.quote.note ? price : found;
  const facts = ['Cabin', 'Bags'].map((label) => flight.facts?.find((f) => f.label === label)?.value).filter(Boolean).join(', ');

  const seller = (shown: SellerPrice, includes: string) => (
    <li className={using === shown ? 'selected' : undefined}>
      <p className="seller-name"><b>{nameOf(shown)}</b><span>{includes}</span></p>
      <p className="fare">
        {formatMoney(shown.fareInDisplayCurrency)}
        {shown.fare.currency !== shown.fareInDisplayCurrency.currency && <span>{formatMoney(shown.fare)}</span>}
        <span className={`quote ${shown.quote.kind}`}>{QUOTE_LABEL[shown.quote.kind]}</span>
      </p>
      <button type="button" className="switch-mode" aria-pressed={using === shown} aria-disabled={busy || using === shown} onClick={() => { if (!busy && using !== shown) actions.onSeller(flight.offerId, shown.site); }}>
        {using === shown ? 'In your total' : 'Use this price'}<span className="sr-only">, {nameOf(shown)}</span>
      </button>
    </li>
  );

  return (
    <section className="sellers" aria-label="Compare prices for this flight">
      <h4>Compare prices</h4>
      <ul>
        {seller(found, facts)}
        {seller(price, price.includes ?? 'Cabin and bags may differ')}
      </ul>
      <p role="status"><b>{difference(found, price)}</b>{found.fare.currency !== price.fare.currency && ' The prices were in different currencies.'} Bags and fare rules can differ.</p>
    </section>
  );
}
