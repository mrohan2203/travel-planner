import { useState } from 'react';
import type { Account, AppConfig, Booking } from '../../shared/types.ts';

interface Props {
  booking: Booking;
  account: Account | null;
  email: AppConfig['email'];
  /** Signs in first when needed. Gives the address it went to, or undefined when the traveller changed their mind. */
  onSend: () => Promise<string | undefined>;
  onKeep: () => void;
}

/** Sends the whole trip as one email, and saves it to an account. */
export function TicketEmail({ booking, account, email, onSend, onKeep }: Props) {
  const [state, setState] = useState<{ sending?: true; sentTo?: string; error?: string }>({});
  const needed = booking.segments.filter((r) => r.status !== 'not_required');
  const booked = needed.filter((r) => r.status === 'marked_booked' || r.status === 'confirmed');
  const bare = new Set(booking.itinerary.journeys.flatMap((j) => j.segments.filter((s) => s.mode !== 'transit').map((s) => s.id)));
  const unnamed = booked.filter((r) => !r.confirmationId && bare.has(r.segmentId)).length;
  const send = async () => {
    setState({ sending: true });
    try {
      setState({ sentTo: await onSend() });
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };
  return (
    <div className="save-share ticket-email">
      {email && (
        <>
          <button type="button" className={booked.length === needed.length ? 'primary' : 'secondary'} disabled={state.sending} onClick={() => void send()}>{state.sending ? 'Sending…' : 'Email my ticket'}</button>
          {!state.sentTo && !state.error && (
            <p>
              The whole trip in one email{account && ` to ${account.email}`}.
              {unnamed > 0 && ` ${unnamed === 1 ? 'One booking has' : `${unnamed} bookings have`} no reference yet. Add ${unnamed === 1 ? 'it' : 'them'} first to have ${unnamed === 1 ? 'it' : 'them'} on the ticket.`}
            </p>
          )}
        </>
      )}
      <p role="status">{state.sentTo && (email === 'outbox' ? 'Email is not set up yet, so the ticket was saved in data/outbox, in the app’s folder.' : `Sent to ${state.sentTo}.`)}</p>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {!booking.inAccount && <button type="button" className="secondary" onClick={onKeep}>Save to my account</button>}
    </div>
  );
}
