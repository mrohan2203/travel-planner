import type { ReactNode } from 'react';
import type { Booking, BookingStatus, SegmentBooking, SegmentBookingStatus } from '../../shared/types.ts';
import { formatMoney } from './format.ts';
import { JourneyView } from './JourneyView.tsx';

/** The statuses the booking agent uses. The others belong to ChecklistView. */
const STATUS: Record<Exclude<SegmentBookingStatus, 'to_book' | 'marked_booked' | 'to_cancel'>, { text: string; tone: 'good' | 'bad' | 'busy' | 'plain' }> = {
  pending: { text: 'Waiting', tone: 'plain' },
  booking: { text: 'Booking…', tone: 'busy' },
  confirmed: { text: 'Booked', tone: 'good' },
  not_required: { text: 'No booking needed', tone: 'plain' },
  failed: { text: 'Not booked', tone: 'bad' },
  skipped: { text: 'Not attempted', tone: 'plain' },
  cancelling: { text: 'Cancelling…', tone: 'busy' },
  cancelled: { text: 'Cancelled', tone: 'plain' },
  cancel_failed: { text: 'Still booked, cancel it yourself', tone: 'bad' },
};

function BookingStatusLine({ record }: { record: SegmentBooking }) {
  const { text, tone } = STATUS[record.status as keyof typeof STATUS];
  return (
    <div className={`status ${tone}`}>
      <b>{text}</b>
      {record.confirmationId && <span>Confirmation <code>{record.confirmationId}</code></span>}
      {record.error && <p>{record.error.message}</p>}
    </div>
  );
}

interface Props {
  booking: Booking;
  /** True when no provider really sells the tickets. */
  simulated: boolean;
  busy: boolean;
  error: string | null;
  /** The button that emails the ticket. */
  ticket?: ReactNode;
  onReplan: () => void;
  onNewTrip: () => void;
}

export function BookingView({ booking, simulated, busy, error, ticket, onReplan, onNewTrip }: Props) {
  const records = new Map(booking.segments.map((r) => [r.segmentId, r]));
  const needed = booking.segments.filter((r) => r.status !== 'not_required');
  const done = needed.filter((r) => r.status === 'confirmed').length;
  const charged = booking.chargedByCurrency;

  const status = booking.status as Exclude<BookingStatus, 'awaiting_traveler' | 'marked_booked'>;
  const panel = {
    in_progress: booking.failure
      ? { title: 'Cancelling', body: `${booking.failure.message} The segments already booked are being cancelled.` }
      : { title: 'Booking your trip', body: `${done} of ${needed.length} booked. Keep this page open.` },
    confirmed: { title: 'Your trip is booked', body: `All ${needed.length === 1 ? 'set' : `${needed.length} segments are confirmed`} for ${booking.traveler?.name}.` },
    rolled_back: {
      title: 'The trip was not booked',
      body: `${booking.failure?.message ?? 'A segment could not be booked.'} Everything booked before it was cancelled, so you owe nothing.`,
    },
    needs_attention: {
      title: 'Some segments need your attention',
      body: `${booking.failure ? `${booking.failure.message} ` : 'Booking was interrupted. '}At least one booking may still be active. Contact the provider with the confirmation ID shown on it.`,
    },
  }[status];

  return (
    <div className="columns">
      <div>
        {booking.itinerary.journeys.map((j) => (
          <JourneyView key={j.direction} journey={j} itinerary={booking.itinerary} renderExtra={(s) => <BookingStatusLine record={records.get(s.id)!} />} />
        ))}
      </div>
      <aside className={`panel outcome ${booking.status}`}>
        <span className="outcome-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d={{ in_progress: 'M12 6v6l4 2', confirmed: 'm5 12.5 4.5 4.5L19 7.5', rolled_back: 'M7 7l10 10M17 7 7 17', needs_attention: 'M12 5v8M12 18v.01' }[status]} /></svg>
        </span>
        <div role="status">
          <h2 tabIndex={-1}>{panel.title}</h2>
          <p>{panel.body}</p>
          {simulated && <p className="notice">This is a simulation. No tickets are bought and nothing is charged.</p>}
        </div>
        <dl>
          <dt>{booking.status === 'in_progress' ? 'Booked so far' : 'Total fare'}</dt>
          <dd className="total">{formatMoney(booking.totalFare)}</dd>
          {(charged.length > 1 || (charged[0] && charged[0].currency !== booking.totalFare.currency)) && (
            <>
              <dt>Charged as</dt>
              <dd>{charged.map((m) => formatMoney(m)).join(' + ')}</dd>
            </>
          )}
        </dl>
        {booking.status === 'rolled_back' && (
          <button className="primary" onClick={onReplan} disabled={busy}>{busy ? 'Planning…' : 'Find another option'}</button>
        )}
        {booking.status === 'confirmed' && ticket}
        {booking.status !== 'in_progress' && <button className="quiet" onClick={onNewTrip}>Plan a new trip</button>}
        {error && <p className="error" role="alert">{error}</p>}
      </aside>
    </div>
  );
}
