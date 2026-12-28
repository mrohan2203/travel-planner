import { useEffect, useState } from 'react';
import { recheckedOn } from '../../shared/cost.ts';
import type { Segment, SegmentBooking } from '../../shared/types.ts';
import { formatMoney } from './format.ts';

/** A check this recent is still good when the page is opened again. */
const FRESH_MS = 10 * 60_000;
/** Checks started by the page itself, so that each step gets one. */
const started = new Set<string>();

const clock = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

function result(segment: Segment, { priceCheck }: SegmentBooking): { text: string; warn?: boolean } | undefined {
  if (!priceCheck) return undefined;
  const { fareInDisplayCurrency: now } = segment;
  const provider = recheckedOn(segment);
  const { result: found, was, at } = priceCheck;
  if (found === 'same') return { text: `Still ${formatMoney(now)} on ${provider}, checked ${clock(at)}.` };
  if (found === 'changed' && was) {
    const up = now.amountMinor > was.amountMinor;
    return { text: `Now ${formatMoney(now)} on ${provider}, ${up ? 'up' : 'down'} from ${formatMoney(was)}. Checked ${clock(at)}.`, warn: up };
  }
  if (found === 'missing') return { text: `${provider} did not list this flight at ${clock(at)}. It may be sold out, so look for it before you pay.`, warn: true };
  return { text: `The price could not be checked at ${clock(at)}. Compare it with ${formatMoney(now)} before you pay.`, warn: true };
}

/** Looks the flight's price up again when it is time to book it, and says what changed. */
export function PriceRecheck({ bookingId, segment, record, onCheck }: { bookingId: string; segment: Segment; record: SegmentBooking; onCheck: (segmentId: string) => Promise<void> }) {
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    await onCheck(segment.id);
    setChecking(false);
  };
  useEffect(() => {
    const key = `${bookingId}/${segment.id}`;
    const at = record.priceCheck?.at;
    if (started.has(key) || (at && Date.now() - Date.parse(at) < FRESH_MS)) return;
    started.add(key);
    void check();
    // Only when the step changes. Later checks are the traveller's own.
  }, [bookingId, segment.id]);
  const found = result(segment, record);
  return (
    <div className={`price-check${found?.warn && !checking ? ' notice' : ''}`}>
      <p role="status">{checking ? `Checking the price on ${recheckedOn(segment)} again…` : found?.text}</p>
      {!checking && <button type="button" className="quiet" onClick={() => void check()}>Check the price again</button>}
    </div>
  );
}
