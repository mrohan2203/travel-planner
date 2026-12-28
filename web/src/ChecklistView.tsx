import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { recheckedOn } from '../../shared/cost.ts';
import { journeyPrefix } from '../../shared/trip.ts';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Booking, HeldBooking, Money, Segment, SegmentBooking } from '../../shared/types.ts';
import type { StepReport } from './api.ts';
import { clockDate, clockTime, formatDate, formatMoney, formatTime, formatTotal, MODE_LABEL, placeName, QUOTE_LABEL } from './format.ts';
import { JourneyView, ModeIcon } from './JourneyView.tsx';
import { PriceRecheck } from './PriceRecheck.tsx';
import { SaveShare } from './SaveShare.tsx';
import { bookLabel, openedSteps, rememberOpened, SiteLink } from './sites.tsx';

type Detail = [label: string, value: string];

/** What another site may ask for, in the order people type it. */
function detailsOf(s: Segment, travellers: string): Detail[] {
  const when = (iso: string, place: Segment['from']) => `${formatDate(iso, place)}, ${formatTime(iso, place)}`;
  const cabin = s.facts?.find((f) => f.label === 'Cabin' || f.label === 'Class');
  return [
    ...(s.flights && s.flights.length > 1 ? s.flights : []).map((f, i): Detail => [
      `Flight ${i + 1}`,
      `${f.airline}${f.number ? ` ${f.number}` : ''}, ${f.from.code} to ${f.to.code}, ${clockDate(f.departLocal)}, ${clockTime(f.departLocal)}`,
    ]),
    ...(s.flights?.length === 1 ? [['Flight', s.serviceName] satisfies Detail] : []),
    [s.mode === 'cab' ? 'Pickup' : 'From', placeName(s.from)],
    [s.mode === 'cab' ? 'Drop-off' : 'To', placeName(s.to)],
    [s.mode === 'cab' ? 'Pickup time' : 'Leaves', when(s.departAt, s.from)],
    ['Arrives', when(s.arriveAt, s.to)],
    ['Travellers', travellers],
    ...(cabin ? [[cabin.label, cabin.value] satisfies Detail] : []),
  ];
}

function CopyButton({ details }: { details: Detail[] }) {
  const [label, setLabel] = useState('Copy details');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details.map(([k, v]) => `${k}: ${v}`).join('\n'));
      setLabel('Copied');
    } catch {
      setLabel('Could not copy');
    }
    setTimeout(() => setLabel('Copy details'), 2000);
  };
  return <button type="button" className="quiet" onClick={() => void copy()} aria-live="polite">{label}</button>;
}

interface RowProps {
  segment: Segment;
  record: SegmentBooking;
  travellers: string;
  currencies: string[];
  direction?: string;
  number: number;
  /** The one to book now. Later ones wait, and earlier ones are done. */
  current: boolean;
  busy: boolean;
  onReport: (segmentId: string, report: StepReport) => void;
}

function BookingRow({ segment: s, record, travellers, currencies, direction, number, current, busy, onReport }: RowProps) {
  const [adding, setAdding] = useState(false);
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [paidIn, setPaidIn] = useState(s.fareInDisplayCurrency.currency);
  const row = useRef<HTMLLIElement>(null);
  const wasCurrent = useRef(current);
  // Bring the next step into view when the one before it is done.
  useEffect(() => {
    if (current && !wasCurrent.current) {
      row.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    wasCurrent.current = current;
  }, [current]);
  const report = (r: StepReport) => {
    setAdding(false);
    onReport(s.id, r);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const paid = Number(amount.replace(/[,\s]/g, ''));
    report({ outcome: 'booked', reference: reference.trim(), ...(paid > 0 ? { paid: { amount: paid, currency: paidIn } } : {}) });
  };
  const edit = () => {
    setReference(record.confirmationId ?? '');
    setAmount(record.paid ? majorUnits(record.paid) : '');
    if (record.paid) setPaidIn(record.paid.currency);
    setAdding(true);
  };
  const details = detailsOf(s, travellers);
  const [link, other] = record.links ?? [];
  const { status } = record;
  const waiting = status === 'to_book' && !current;
  const transit = s.mode === 'transit';
  return (
    <li ref={row} className={`book-row ${s.mode} ${status}${current ? ' current' : ''}${waiting ? ' waiting' : ''}`} aria-current={current ? 'step' : undefined}>
      <div className="book-head">
        <ModeIcon mode={s.mode} />
        <div>
          <p className="step">Step {number}</p>
          <h3>{direction}{MODE_LABEL[s.mode]} <span>{s.serviceName}</span></h3>
          {status === 'marked_booked' && <p className="status good"><b>{transit ? 'You marked this as done' : 'You marked this as booked'}</b>{record.confirmationId && <span>Reference <code>{record.confirmationId}</code></span>}</p>}
          {waiting && <p className="status"><span>{formatDate(s.departAt, s.from)}, {formatTime(s.departAt, s.from)}</span></p>}
          {status === 'failed' && <p className="status bad"><b>Not available</b></p>}
          {status === 'skipped' && <p className="status"><b>Not booked</b></p>}
          {status === 'cancelled' && <p className="status"><b>You cancelled this</b></p>}
          {status === 'to_cancel' && <p className="status bad"><b>Still booked</b><span>Cancel it on {link?.site ?? 'the site you used'} if your new plan leaves it out.</span></p>}
        </div>
        <p className="fare">{formatMoney(record.paid ?? s.fareInDisplayCurrency)}<span className={`quote ${record.paid ? 'entered' : s.quote.kind}`}>{record.paid ? 'You paid' : QUOTE_LABEL[s.quote.kind]}</span></p>
      </div>
      {(current || status === 'to_cancel') && (
        <dl className="facts">{details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      )}
      {current && link && <p className="site-note"><b>{link.site}:</b> {link.opens}</p>}
      {adding ? (
        <form className="report" onSubmit={save}>
          <div>
            <label htmlFor={`ref-${s.id}`}>Booking reference</label>
            <input id={`ref-${s.id}`} value={reference} maxLength={60} autoComplete="off" autoFocus onChange={(e) => setReference(e.target.value)} />
          </div>
          <div>
            <label htmlFor={`paid-${s.id}`}>Total paid</label>
            <span className="paid-entry">
              <input id={`paid-${s.id}`} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,\s]/g, ''))} />
              <select aria-label="Currency paid in" value={paidIn} onChange={(e) => setPaidIn(e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
            </span>
          </div>
          <button className="secondary" disabled={busy}>Save</button>
          <button type="button" className="quiet" onClick={() => setAdding(false)}>Back</button>
        </form>
      ) : (
        <div className="book-actions">
          {current && (
            <>
              <CopyButton details={details} />
              {other && <SiteLink link={other} className="quiet">{other.sellsTickets === false ? `See route on ${other.site}` : `Try ${other.site} instead`}</SiteLink>}
            </>
          )}
          {status === 'to_cancel' && <button type="button" className="secondary" disabled={busy} onClick={() => report({ outcome: 'cancelled' })}>I cancelled this</button>}
          {status === 'marked_booked' && !transit && (
            <button type="button" className="quiet" onClick={edit}>{record.confirmationId || record.paid ? 'Change reference or price paid' : 'Add reference and price paid'}</button>
          )}
          {(status === 'marked_booked' || status === 'failed') && <button type="button" className="quiet" disabled={busy} onClick={() => report({ outcome: 'undo' })}>{status === 'failed' ? 'Undo' : 'Not booked after all'}</button>}
        </div>
      )}
    </li>
  );
}

const sellsOut = (s: Segment) => s.mode === 'flight' || s.mode === 'train';
/** An amount as people type it, such as 548.20. */
const majorUnits = ({ amountMinor, currency }: Money) => {
  const decimals = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return (amountMinor / 10 ** decimals).toFixed(decimals);
};

type Row = { s: Segment; record: SegmentBooking };

/** Too soon after the last step to be a new decision. */
const DOUBLE_CLICK_MS = 1000;

/**
 * The one button that drives the whole run. It opens the site for this step.
 * After that, one press says this step is booked and opens the next site.
 */
function BookButton({ current: { s, record }, next, opened, busy, onOpened, onReport }: {
  current: Row; next?: Row; opened: boolean; busy: boolean; onOpened: (segmentId: string) => void; onReport: RowProps['onReport'];
}) {
  const shownAt = useRef(Date.now());
  const blocked = () => busy || Date.now() - shownAt.current < DOUBLE_CLICK_MS;
  const link = record.links?.[0];
  const site = next?.record.links?.[0];
  const name = MODE_LABEL[s.mode];
  if (link && !opened) {
    return <SiteLink link={link} className="primary" blocked={() => busy} onOpen={() => onOpened(s.id)}>{bookLabel(s.mode, link.site)}</SiteLink>;
  }
  const done = s.mode === 'transit' ? 'Transit is sorted' : `${name} is booked`;
  const finish = () => {
    if (next && site) onOpened(next.s.id);
    onReport(s.id, { outcome: 'booked' });
  };
  return (
    <>
      {next && site
        ? <SiteLink link={site} className="primary two-line" blocked={blocked} onOpen={finish}><span>{done}.</span> {bookLabel(next.s.mode, site.site)}</SiteLink>
        : <button type="button" className="primary" onClick={() => { if (!blocked()) finish(); }}>{done}. Finish</button>}
      <div className="run-links">
        {link && <SiteLink link={link} className="quiet">Open {link.site} again</SiteLink>}
        <button type="button" className="quiet" disabled={busy} onClick={() => onReport(s.id, { outcome: 'unavailable' })}>{name} is not available</button>
      </div>
    </>
  );
}

interface Props {
  booking: Booking;
  busy: boolean;
  error: string | null;
  currencies: string[];
  onReport: RowProps['onReport'];
  /** Looks up the price of a flight again. */
  onCheckPrice: (segmentId: string) => Promise<void>;
  onReplan: () => void;
  onNewTrip: () => void;
  onTripDay: () => void;
  /** The button that emails the ticket. */
  ticket?: ReactNode;
  /** Deletes this trip from the server. */
  onDelete: () => void;
}

/** Asks once more, because a deleted trip cannot be brought back. */
function DeleteTrip({ busy, booked, onDelete }: { busy: boolean; booked: boolean; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="quiet" onClick={() => setAsking(true)}>Delete this trip</button>;
  return (
    <div className="delete-trip" role="group" aria-label="Delete this trip">
      <p>Delete this trip and its references for good?{booked && ' Your bookings on other sites stay as they are.'}</p>
      <button type="button" className="secondary" disabled={busy} onClick={onDelete}>Delete</button>
      <button type="button" className="quiet" autoFocus onClick={() => setAsking(false)}>Keep it</button>
    </div>
  );
}

/** Booked for a plan that this one replaced. */
function Leftovers({ items, busy, onReport }: { items: HeldBooking[]; busy: boolean; onReport: RowProps['onReport'] }) {
  return (
    <section className="leftovers" aria-labelledby="leftovers-title">
      <h3 id="leftovers-title">Not used in this plan</h3>
      <ul>
        {items.map(({ segment: s, reference, site, cancelled }) => (
          <li key={s.id}>
            <p>
              <b>{MODE_LABEL[s.mode]}, {s.serviceName}</b>
              <span>{formatDate(s.departAt, s.from)}, {formatTime(s.departAt, s.from)}, {placeName(s.from)} to {placeName(s.to)}</span>
              {reference && <span>Reference <code>{reference}</code></span>}
              <span>{cancelled ? 'You cancelled this.' : `Cancel or change it on ${site ?? 'the site you used'}.`}</span>
            </p>
            <button type="button" className={cancelled ? 'quiet' : 'secondary'} disabled={busy} onClick={() => onReport(s.id, { outcome: cancelled ? 'undo' : 'cancelled' })}>
              {cancelled ? 'Undo' : 'I cancelled this'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Takes the traveller through the bookings one at a time, flights and trains first, each on its provider's own site. */
export function ChecklistView({ booking, busy, error, currencies, onReport, onCheckPrice, onReplan, onNewTrip, onTripDay, ticket, onDelete }: Props) {
  const [opened, setOpened] = useState(() => openedSteps(booking.id));
  const segments = new Map(booking.itinerary.journeys.flatMap((j) => j.segments.map((s) => [s.id, { s, direction: journeyPrefix(j, booking.itinerary.request) }])));
  // The records are in the order to book them.
  const rows = booking.segments
    .map((record) => ({ ...segments.get(record.segmentId)!, record }))
    .filter(({ record }) => record.status !== 'not_required');
  const booked = rows.filter(({ record }) => record.status === 'marked_booked').length;
  const held = rows.some(({ record }) => record.status === 'to_cancel');
  const { failure, leftovers } = booking;
  const now = failure ? -1 : rows.findIndex(({ record }) => record.status === 'to_book');
  const ridesLast = rows.some(({ s }) => sellsOut(s)) && rows.some(({ s }) => !sellsOut(s));
  const done = booked === rows.length;
  const current = rows[now];
  const next = rows.find(({ record }, i) => i !== now && record.status === 'to_book');
  const site = current?.record.links?.[0]?.site;
  const isOpen = current !== undefined && opened.includes(current.s.id);

  return (
    <div className="columns run">
      <div>
        <section className="journey" aria-labelledby="book-title">
          <h2 id="book-title">Your bookings</h2>
          <p className="route">{ridesLast ? 'Flights and trains first, because they can sell out. Rides come after. ' : ''}The details are here to check or type in on each site.</p>
          {leftovers && <Leftovers items={leftovers} busy={busy} onReport={onReport} />}
          <ol className="book-list">
            {rows.map(({ s, record, direction }, i) => (
              <BookingRow key={s.id} segment={s} record={record} travellers={partyText(partyOf(booking.itinerary.request))} currencies={currencies} direction={direction} number={i + 1} current={i === now} busy={busy} onReport={onReport} />
            ))}
          </ol>
        </section>
        <details className="itinerary">
          <summary>Full itinerary</summary>
          {booking.itinerary.journeys.map((j) => <JourneyView key={j.direction} journey={j} itinerary={booking.itinerary} />)}
        </details>
      </div>
      <aside className="panel">
        <div role="status">
          <h2 tabIndex={-1}>{failure ? 'One part is not available' : current ? `Step ${now + 1} of ${rows.length}: ${MODE_LABEL[current.s.mode].toLowerCase()}` : 'You marked every part as booked'}</h2>
          <p>
            {failure
              ? `${failure.message} ${held ? 'Look for a new plan before you cancel anything. It keeps what you booked where it can.' : 'You have nothing to cancel.'}`
              : done
                ? 'Check that each site sent you a confirmation.'
                : !isOpen
                  ? 'Opens in a new tab. Come back here afterwards.'
                  : current!.s.mode === 'transit'
                    ? `${site} is open in another tab. Continue when you have a ticket, or if you will pay on the day.`
                    : `${site} is open in another tab. Book there, then come back and continue.`}
          </p>
        </div>
        {current && recheckedOn(current.s) && <PriceRecheck key={current.s.id} bookingId={booking.id} segment={current.s} record={current.record} onCheck={onCheckPrice} />}
        {current && (
          <BookButton
            key={`${current.s.id}${isOpen}`} current={current} next={next} opened={isOpen} busy={busy}
            onOpened={(id) => setOpened(rememberOpened(booking.id, id))} onReport={onReport}
          />
        )}
        {failure && <button className="primary" onClick={onReplan} disabled={busy}>{busy ? 'Planning…' : 'Find another option'}</button>}
        {error && <p className="error" role="alert">{error}</p>}
        <ol className="steps" aria-hidden="true">
          {rows.map(({ s, record }, i) => <li key={s.id} className={`${s.mode}${record.status === 'marked_booked' ? ' done' : ''}${i === now ? ' now' : ''}`} />)}
        </ol>
        <dl>
          <dt>Booked so far</dt>
          <dd className="total">{formatMoney(booking.totalFare)}</dd>
          <dd>of {formatTotal(booking.itinerary.totalFare, rows.map(({ s }) => s)).replace('About', 'about')}</dd>
        </dl>
        <p className="small">This app cannot see what you buy, so it counts what you tell it. It uses its own price until you add what you paid.</p>
        {!failure && ticket}
        {!failure && <button type="button" className={done && !ticket ? 'primary' : 'secondary'} onClick={onTripDay}>Open trip day</button>}
        {!failure && <SaveShare itinerary={booking.itinerary} references={Object.fromEntries(booking.segments.flatMap((r) => (r.confirmationId ? [[r.segmentId, r.confirmationId]] : [])))} />}
        <button className="quiet" onClick={onNewTrip}>Plan a new trip</button>
        <DeleteTrip busy={busy} booked={booked > 0} onDelete={onDelete} />
      </aside>
    </div>
  );
}
