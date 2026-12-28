import { useId, useState, type FormEvent } from 'react';
import type { BookingLink, Money, Segment, SellerPrice } from '../../shared/types.ts';
import { formatMoney, QUOTE_LABEL } from './format.ts';
import { SiteLink } from './sites.tsx';

export interface FlightPriceActions {
  /** Where each flight can be booked, by offer ID. */
  links: Record<string, BookingLink[]>;
  currencies: string[];
  /** The currency totals are shown in. */
  currency: string;
  /** True while the airlines' own prices are being looked up. */
  checking: boolean;
  /** Who the prices are for, such as "2 adults". */
  travellers: string;
  onSeller: (offerId: string, site: string) => void;
  onPrice: (offerId: string, price: { amount: number; currency: string } | null) => void;
}

const foundPrice = (s: Segment): SellerPrice =>
  s.sellers?.[0] ?? { site: s.provider, fare: s.fare, fareInDisplayCurrency: s.fareInDisplayCurrency, quote: s.quote };
const nameOf = ({ site, quote }: SellerPrice) => (quote.kind === 'estimate' ? 'Our estimate' : site);
const airlineOf = (links?: BookingLink[]) => links?.find((l) => l.airline);

/** The airline's price in one line, for the cards that sit side by side. */
export function AirlineLine({ flight, links, checking }: { flight: Segment; links?: BookingLink[]; checking: boolean }) {
  const airline = airlineOf(links);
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
  return <p className="choice-airline"><span>{!airline ? 'No single airline to compare with' : checking && !flight.airlineCheck ? 'Checking the airline’s price…' : 'Airline’s price not checked'}</span></p>;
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

/** What each site charges for the selected flight, and which one to book on. */
export function FlightPrices({ flight, actions, busy }: { flight: Segment; actions: FlightPriceActions; busy?: boolean }) {
  const { currencies, currency, checking, travellers, onSeller, onPrice } = actions;
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [paidIn, setPaidIn] = useState(currency);
  const links = actions.links[flight.offerId] ?? [];
  const airline = airlineOf(links);
  const found = foundPrice(flight);
  const price = flight.sellers?.[1];
  const bookingOn = links[0]?.site;
  const facts = ['Cabin', 'Bags'].map((label) => flight.facts?.find((f) => f.label === label)?.value).filter(Boolean).join(', ');
  const value = Number(amount.replace(/[,\s]/g, ''));
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (busy || !(value > 0)) return;
    setEditing(false);
    onPrice(flight.offerId, { amount: value, currency: paidIn });
  };

  const seller = (site: string, name: string, shown: SellerPrice | undefined, includes: string) => (
    <li className={bookingOn === site ? 'selected' : undefined}>
      <p className="seller-name"><b>{name}</b><span>{includes}</span></p>
      <p className="fare">
        {shown ? formatMoney(shown.fareInDisplayCurrency) : 'Not checked'}
        {shown && shown.fare.currency !== shown.fareInDisplayCurrency.currency && <span>{formatMoney(shown.fare)}</span>}
        {shown && <span className={`quote ${shown.quote.kind}`}>{QUOTE_LABEL[shown.quote.kind]}</span>}
      </p>
      {links.some((l) => l.site === site) && (
        <button type="button" className="switch-mode" aria-pressed={bookingOn === site} aria-disabled={busy || bookingOn === site} onClick={() => { if (!busy && bookingOn !== site) onSeller(flight.offerId, site); }}>
          {bookingOn === site ? 'Booking here' : 'Book here instead'}<span className="sr-only">, {name}</span>
        </button>
      )}
    </li>
  );

  return (
    <section className="sellers" aria-label="Compare prices for this flight">
      <h4>Compare prices</h4>
      <ul>
        {seller(found.site, nameOf(found), found, facts)}
        {airline && seller(airline.site, airline.site, price, price ? price.includes ?? 'Check the cabin and bags match' : 'Its own site')}
      </ul>
      <div role="status">
        {price
          ? <p><b>{difference(found, price)}</b>{found.fare.currency !== price.fare.currency && ' The prices were in different currencies.'} Bags and fare rules can differ, so check them before you pay.</p>
          : !airline
            ? <p>This trip mixes airlines that may not sell it together, so there is no one airline price to compare with.</p>
            : checking && !flight.airlineCheck
              ? <p>Checking the airline’s own price…</p>
              : <p>{flight.airlineCheck ?? 'The app has not checked the airline’s own price.'} Open its site, then enter the price you see for this flight.{bookingOn === airline.site && ` Until then, the total uses ${found.quote.kind === 'estimate' ? 'our estimate' : `the ${found.site} price`}.`}</p>}
      </div>
      {airline && (price && !editing ? (
        <div className="seller-links">
          <SiteLink link={airline} className="quiet">Open {airline.site}</SiteLink>
          <button type="button" className="quiet" onClick={() => { setAmount(''); setEditing(true); }}>Change its price</button>
          {price.quote.kind === 'entered' && <button type="button" className="quiet" disabled={busy} onClick={() => onPrice(flight.offerId, null)}>Remove it</button>}
        </div>
      ) : (!checking || editing) && (
        <form onSubmit={save}>
          <SiteLink link={airline} className="quiet">Open {airline.site}</SiteLink>
          <div className="price-entry">
            <label className="sr-only" htmlFor={`${id}-amount`}>Price on {airline.site}, for {travellers}</label>
            <input id={`${id}-amount`} inputMode="decimal" autoComplete="off" placeholder={`Price for ${travellers}`} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,\s]/g, ''))} />
            <label className="sr-only" htmlFor={`${id}-currency`}>Currency</label>
            <select id={`${id}-currency`} value={paidIn} onChange={(e) => setPaidIn(e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
            <button className="secondary" disabled={busy || !(value > 0)}>Compare</button>
          </div>
        </form>
      ))}
    </section>
  );
}
