import { useEffect, useId, useState } from 'react';
import { partyOf, seatsOf } from '../../shared/party.ts';
import type { Itinerary, Segment } from '../../shared/types.ts';
import { formatMoney } from './format.ts';

export type CostChange = { cardFeePercent: number } | { offerId: string; fee: number | null };

/** A number that is sent once the traveller is done with it, not on every key. */
function CostInput({ label, value, unit, busy, onSave }: { label: string; value: number; unit: string; busy: boolean; onSave: (value: number) => void }) {
  const id = useId();
  const shown = value ? String(value) : '';
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const save = () => {
    const next = Number(text.replace(/[,\s]/g, '') || 0);
    if (!Number.isFinite(next) || next < 0) setText(shown);
    else if (next !== value) onSave(next);
  };
  return (
    <div className="cost-input">
      <label htmlFor={id}>{label}</label>
      <span><input id={id} inputMode="decimal" autoComplete="off" placeholder="0" value={text} readOnly={busy} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} /> {unit}</span>
    </div>
  );
}

const decimals = (currency: string) => 10 ** new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!;
const bagText = (cabin: number, checked: number) => [cabin ? 'a cabin bag' : '', checked === 1 ? 'a checked bag' : checked ? `${checked} checked bags` : ''].filter(Boolean).join(' and ');

/** What the total is made of, with the costs that fares leave out. */
export function TrueTotal({ itinerary, busy, onChange }: { itinerary: Itinerary; busy: boolean; onChange: (change: CostChange) => void }) {
  const segments = itinerary.journeys.flatMap((j) => j.segments);
  const { currency, bags, cardFeePercent = 0 } = itinerary.request;
  const sum = (amounts: number[]) => ({ currency, amountMinor: amounts.reduce((a, b) => a + b, 0) });
  const fee = (kind: 'card' | 'entered') => sum(segments.flatMap((s) => (s.fees ?? []).filter((f) => f.kind === kind).map((f) => f.amount.amountMinor)));
  const [card, entered] = [fee('card'), fee('entered')];
  const flights = segments.filter((s) => s.mode === 'flight');
  const missing = flights.filter((s) => s.bagsMissing);
  // The bags were priced by the site that found the flight, not by the airline.
  const airlinePrice = flights.some((s) => s.sellers?.[1] && s.quote.note === s.sellers[1].quote.note);
  const wanted = bags && `${bagText(bags.cabin, bags.checked)}${seatsOf(partyOf(itinerary.request)) > 1 ? ' each' : ''}`;
  const name = (s: Segment) => s.flights?.map((f) => f.number ?? f.airline).join(', ') ?? s.serviceName;
  const ownFee = (s: Segment) => (s.fees?.find((f) => f.kind === 'entered')?.amount.amountMinor ?? 0) / decimals(currency);
  return (
    <section className="true-total" aria-label="What the total includes">
      <dl>
        <div><dt>Fares</dt><dd>{formatMoney(sum(segments.map((s) => s.fareInDisplayCurrency.amountMinor)))}</dd></div>
        {entered.amountMinor > 0 && <div><dt>Seats, bags and other</dt><dd>{formatMoney(entered)}</dd></div>}
        {card.amountMinor > 0 && <div><dt>Card fee</dt><dd>{formatMoney(card)}</dd></div>}
      </dl>
      {flights.length > 0 && (missing.length
        ? <p className="notice">The fare for {missing.map(name).join(' and ')} leaves out {wanted}. Add what the airline charges below.</p>
        : <p className="small">{wanted ? airlinePrice ? `You are using the airline’s own price, so check that it includes ${wanted}.` : `The flight price includes ${wanted}.` : 'The flight price is for a small bag. To price more bags, choose Edit trip.'}</p>)}
      <details>
        <summary>Add seat and card fees</summary>
        {flights.map((s) => (
          <CostInput key={s.offerId} label={`Seats, bags and other for ${name(s)}`} unit={currency} value={ownFee(s)} busy={busy} onSave={(v) => onChange({ offerId: s.offerId, fee: v || null })} />
        ))}
        <CostInput label={`My card's fee for paying outside ${currency}`} unit="%" value={cardFeePercent} busy={busy} onSave={(v) => onChange({ cardFeePercent: v })} />
      </details>
    </section>
  );
}
