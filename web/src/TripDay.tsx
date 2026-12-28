/** The day of travel on one screen: what to do next, what runs late, and what that means for the rest. */
import { useEffect, useState, type FormEvent } from 'react';
import type { Booking, Journey } from '../../shared/types.ts';
import { journeyName } from '../../shared/trip.ts';
import { followJourney, type LiveLeg, type LiveSegment } from '../../shared/tripDay.ts';
import { formatDate, formatDuration, formatMoney, formatTime, MODE_LABEL, placeName } from './format.ts';
import { FlightGuide } from './FlightGuide.tsx';
import { ModeIcon } from './JourneyView.tsx';
import { OwedNow } from './Rights.tsx';
import { SaveShare } from './SaveShare.tsx';
import { SiteLink } from './sites.tsx';

export type DelayChange = { segmentId: string; leg: number; minutes: number | null; cancelled?: boolean };

const TICK_MS = 15_000;
const STATUS_EVERY_MS = 10 * 60_000;
const iso = (time: number) => new Date(time).toISOString();
const away = (minutes: number) => (minutes >= 48 * 60 ? `${Math.round(minutes / 1440)} days` : formatDuration(Math.max(0, minutes)));

function Time({ planned, expected, place }: { planned: number; expected: number; place: LiveSegment['segment']['from'] }) {
  return planned === expected
    ? <b>{formatTime(iso(planned), place)}</b>
    : <><s>{formatTime(iso(planned), place)}</s> <b className="moved">{formatTime(iso(expected), place)}</b></>;
}

/** One flight or train: how it is running, and a place to say that it is late. */
function LegStatus({ s, leg, index, busy, onDelay }: { s: LiveSegment; leg: LiveLeg; index: number; busy: boolean; onDelay: (change: DelayChange) => void }) {
  const { segment } = s;
  const flight = segment.flights?.[index];
  const status = leg.running;
  const [minutes, setMinutes] = useState('');
  const save = (e: FormEvent) => {
    e.preventDefault();
    const late = Math.round(Number(minutes));
    if (busy || !minutes.trim() || !Number.isFinite(late) || late < 0) return;
    setMinutes('');
    onDelay({ segmentId: segment.id, leg: index, minutes: late || null });
  };
  const facts = status && [
    status.departTerminal && `Terminal ${status.departTerminal}`, status.gate && `Gate ${status.gate}`,
    status.arriveTerminal && `Lands at terminal ${status.arriveTerminal}`, status.belt && `Bags on belt ${status.belt}`,
  ].filter(Boolean).join(', ');
  const name = flight ? `${flight.number ?? flight.airline}, ${flight.from.code} to ${flight.to.code}` : segment.serviceName;
  const late = status?.departLate || status?.arriveLate || 0;
  return (
    <div className="leg-status">
      <p>
        <b>{name}</b>{' '}
        <span className={status?.cancelled || late > 0 ? 'bad' : status ? 'good' : undefined}>
          {status?.cancelled ? 'Cancelled' : late > 0 ? `${formatDuration(late)} late` : status ? status.status ?? 'On time' : 'As planned'}
        </span>
        {facts && <span className="small">{facts}</span>}
      </p>
      {status && <p className="small">{status.source === 'live' ? 'Live' : 'You entered this'}, {new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(status.checkedAt))}</p>}
      {s.state !== 'done' && (
        <form onSubmit={save}>
          <label>Minutes late <input inputMode="numeric" value={minutes} placeholder="0" onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))} /></label>
          <button className="secondary" disabled={busy || !minutes}>Update</button>
          {status
            ? <button type="button" className="quiet" disabled={busy} onClick={() => onDelay({ segmentId: segment.id, leg: index, minutes: null })}>Back to plan</button>
            : <button type="button" className="quiet" disabled={busy} onClick={() => onDelay({ segmentId: segment.id, leg: index, minutes: null, cancelled: true })}>It is cancelled</button>}
          {flight?.number && <a href={`https://www.google.com/search?q=${encodeURIComponent(`${flight.number.replace(/\s/g, '')} flight status`)}`} target="_blank" rel="noreferrer">Check status<span className="sr-only"> of {flight.number} (opens a new tab)</span></a>}
        </form>
      )}
    </div>
  );
}

function DayJourney({ journey, booking, now, busy, onDelay }: { journey: Journey; booking: Booking; now: number; busy: boolean; onDelay: (change: DelayChange) => void }) {
  const live = followJourney(journey, booking.running ?? {}, now);
  const current = live.segments.find((s) => s.state === 'now' || s.state === 'next');
  const { backup } = journey;
  const missed = live.checks.find((c) => c.kind === 'deadline' && c.spareMin < 0);
  return (
    <section className="journey trip-day" aria-label={`${journeyName(journey.direction, booking.itinerary.request)} journey`}>
      <header>
        <h2>{journeyName(journey.direction, booking.itinerary.request)}</h2>
        <p className="route">{journey.from.label} to {journey.to.label}</p>
      </header>
      <div className="next-step" role="status">
        {!current ? <p className="big">You have arrived</p> : current.state === 'now' ? (
          <>
            <p>Now: {MODE_LABEL[current.segment.mode].toLowerCase()} to {placeName(current.segment.to)}</p>
            <p className="big">There in {away(Math.ceil((current.expectedArrives - now) / 60_000))}</p>
          </>
        ) : (
          <>
            <p>Next: {MODE_LABEL[current.segment.mode].toLowerCase()} from {placeName(current.segment.from)}</p>
            <p className="big">{current.segment.mode === 'flight' || current.segment.mode === 'train' ? 'Departs' : 'Leave'} in {away(Math.floor((current.expectedDeparts - now) / 60_000))}</p>
            <p>{formatTime(iso(current.expectedDeparts), current.segment.from)}, {formatDate(iso(current.expectedDeparts), current.segment.from)}</p>
          </>
        )}
        {current && current.couldWaitMin > 0 && current.state === 'next' && (
          <p>You could leave up to {formatDuration(current.couldWaitMin)} later, but only if the airline or train company says check-in stays open. Bag drop can still close at the first time.</p>
        )}
        {current && <p>At {placeName(journey.to)} by about {formatTime(iso(live.expectedArrives), journey.to)}, {formatDate(iso(live.expectedArrives), journey.to)}</p>}
      </div>
      {current && live.broken && (
        <div className="notice day-alert" role="alert">
          <p><b>{live.broken.kind === 'cancelled' ? `${live.broken.label} is cancelled.` : live.broken.kind === 'deadline' ? `You would be ${formatDuration(-missed!.spareMin)} too late.` : `${live.broken.label}: this may no longer work.`}</b></p>
          {live.broken.kind !== 'deadline' && <p>Ask the airline or train company first. On one ticket, they normally move you to another service at no cost.</p>}
          {backup && Date.parse(backup.departAt) > now && live.broken.kind !== 'deadline' && live.broken.kind !== 'change' && (
            <p>The next flight in your plan was {backup.serviceName} at {formatTime(backup.departAt, backup.from)}, {formatDate(backup.departAt, backup.from)}, for {formatMoney(backup.fareInDisplayCurrency)}. Check that it still has seats.</p>
          )}
        </div>
      )}
      <FlightGuide journey={journey} itinerary={booking.itinerary} />
      <OwedNow segments={journey.segments} running={booking.running ?? {}} />
      <ol className="day-steps">
        {live.segments.map((s) => {
          const record = booking.segments.find((r) => r.segmentId === s.segment.id);
          const link = record?.links?.[0];
          return (
            <li key={s.segment.id} className={`${s.segment.mode} ${s.state}`} aria-current={s === current ? 'step' : undefined}>
              <ModeIcon mode={s.segment.mode} />
              <div>
                <h3>{MODE_LABEL[s.segment.mode]} <span>{s.segment.serviceName}</span></h3>
                <p><Time planned={s.departs} expected={s.expectedDeparts} place={s.segment.from} /> {placeName(s.segment.from)}</p>
                <p><Time planned={s.arrives} expected={s.expectedArrives} place={s.segment.to} /> {placeName(s.segment.to)}{formatDate(iso(s.expectedArrives), s.segment.to) !== formatDate(iso(s.expectedDeparts), s.segment.from) && `, ${formatDate(iso(s.expectedArrives), s.segment.to)}`}</p>
                {record?.confirmationId && <p>Reference <code>{record.confirmationId}</code></p>}
                {s.legs.map((leg, n) => <LegStatus key={leg.key} s={s} leg={leg} index={n} busy={busy} onDelay={onDelay} />)}
                {s === current && link && !s.legs.length && <SiteLink link={link} className="secondary">Open {link.site}</SiteLink>}
              </div>
            </li>
          );
        })}
      </ol>
      {live.checks.length > 0 && (
        <ul className="day-checks" aria-label="Time to spare">
          {live.checks.map((c) => <li key={c.kind + c.label} className={c.tight || c.spareMin < 0 ? 'tight' : undefined}><span>{c.label}</span><b>{c.spareMin < 0 ? `${formatDuration(-c.spareMin)} short` : `${formatDuration(c.spareMin)} to spare`}</b></li>)}
        </ul>
      )}
    </section>
  );
}

interface Props {
  booking: Booking;
  /** Name of the live status source, or null. */
  statusSource: string | null;
  busy: boolean;
  error: string | null;
  onDelay: (change: DelayChange) => void;
  onRefresh: () => void;
  onBack: () => void;
}

export function TripDay({ booking, statusSource, busy, error, onDelay, onRefresh, onBack }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!statusSource) return;
    onRefresh();
    const timer = setInterval(onRefresh, STATUS_EVERY_MS);
    return () => clearInterval(timer);
    // Only a new trip starts the clock again.
  }, [booking.id, statusSource]);

  const { itinerary, running = {} } = booking;
  const over = (j: Journey) => followJourney(j, running, now).expectedArrives <= now;
  // The journey under way comes first, and finished ones go below.
  const journeys = [...itinerary.journeys.filter((j) => !over(j)), ...itinerary.journeys.filter(over)];
  const unbooked = booking.segments.filter((r) => r.status === 'to_book').length;
  return (
    <div className="columns">
      <div>{journeys.map((j) => <DayJourney key={j.direction} journey={j} booking={booking} now={now} busy={busy} onDelay={onDelay} />)}</div>
      <aside className="panel">
        <h2>Trip day</h2>
        <p>Keep this page open while you travel. The next step and the times move along when something runs late.</p>
        {unbooked > 0 && <p className="notice">{unbooked === 1 ? 'One part is' : `${unbooked} parts are`} not marked as booked yet.</p>}
        <p className="small">{statusSource ? `Flight status comes from ${statusSource}, from a day before each flight. You can also enter a delay yourself.` : 'Live flight status is not set up, so enter a delay when the airline tells you.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <SaveShare itinerary={itinerary} references={Object.fromEntries(booking.segments.flatMap((r) => (r.confirmationId ? [[r.segmentId, r.confirmationId]] : [])))} />
        <button type="button" className="quiet" onClick={onBack}>Back to bookings</button>
      </aside>
    </div>
  );
}
