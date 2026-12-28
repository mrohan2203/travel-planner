import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AssistantAnswer, Booking, Itinerary } from '../../shared/types.ts';
import { cheaper, ifCancelled, nextStep, risks, type Tip, type TipAction } from './advice.ts';
import { ApiError, askAssistant } from './api.ts';
import { formatMoney } from './format.ts';

type Trip = { itinerary: Itinerary } | { booking: Booking };
type Entry = { from: 'you' | 'helper'; text?: string; tips?: Tip[] };

const planOf = (trip: Trip) => ('booking' in trip ? trip.booking.itinerary : trip.itinerary);

/**
 * Helps with the trip on screen. The ready answers work for everyone. Typed
 * questions need the server to have a key for the model behind them.
 */
export function Helper({ trip, typed, busy, onAction, onAnswer }: {
  trip: Trip; typed: boolean; busy: boolean;
  /** Does what a button under a tip says. Answers with the trip afterwards, or what went wrong. */
  onAction: (action: TipAction) => Promise<Trip | string>;
  onAnswer: (answer: AssistantAnswer) => void;
}) {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<Entry[]>([]);
  const [text, setText] = useState('');
  const [waiting, setWaiting] = useState(false);
  const conversation = useRef<string>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const add = (...entries: Entry[]) => setLog((now) => [...now, ...entries]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) title.current?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [log, waiting]);

  const close = () => setOpen(false);
  const ready = 'booking' in trip
    ? [{ ask: 'What do I do now?', answer: () => nextStep(trip) }, { ask: 'What could go wrong?', answer: () => risks(planOf(trip)) }, { ask: 'What if it is cancelled?', answer: () => ifCancelled(planOf(trip)) }]
    : [{ ask: 'Make it cheaper', answer: () => cheaper(trip.itinerary) }, { ask: 'What could go wrong?', answer: () => risks(trip.itinerary) }, { ask: 'What if it is cancelled?', answer: () => ifCancelled(trip.itinerary) }, { ask: 'How do I book this?', answer: () => nextStep(trip) }];

  const act = async (action: TipAction) => {
    setWaiting(true);
    const after = await onAction(action);
    setWaiting(false);
    if (typeof after === 'string') return add({ from: 'helper', text: after });
    if (action.kind !== 'check') return add({ from: 'helper', text: `Done. The trip is now ${formatMoney(planOf(after).totalFare)}.` });
    const check = 'booking' in after ? after.booking.segments.find((r) => r.segmentId === action.segmentId)?.priceCheck : undefined;
    const segment = planOf(after).journeys.flatMap((j) => j.segments).find((s) => s.id === action.segmentId);
    const price = segment && formatMoney(segment.fareInDisplayCurrency);
    add({ from: 'helper', text: check?.result === 'same' ? `Still ${price}.` : check?.result === 'changed' ? `It is now ${price}. It was ${formatMoney(check.was!)}. The trip is updated.`
      : check?.result === 'missing' ? 'This flight was not listed this time. Check it on the site before you pay.' : 'The price could not be checked. Try again in a minute.' });
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message || waiting) return;
    setText('');
    add({ from: 'you', text: message });
    setWaiting(true);
    try {
      const answer = await askAssistant({ message, conversationId: conversation.current, ...('booking' in trip ? { bookingId: trip.booking.id } : { itineraryId: trip.itinerary.id }) });
      conversation.current = answer.conversationId;
      onAnswer(answer);
      add({ from: 'helper', text: answer.reply });
    } catch (error) {
      add({ from: 'helper', text: error instanceof ApiError ? error.message : 'Something went wrong. Try again.' });
      setText(message);
    } finally {
      setWaiting(false);
    }
  };

  if (!open) return <button ref={opener} type="button" className="helper-open" aria-label="Booking helper" onClick={() => setOpen(true)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H11l-4 4v-4H4z" /></svg><span>Booking helper</span></button>;
  return (
    <section className="helper" aria-labelledby="helper-title" onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <header>
        <h2 id="helper-title" ref={title} tabIndex={-1}>Booking helper</h2>
        <button type="button" className="quiet" onClick={close}>Close</button>
      </header>
      <div className="helper-log" role="log">
        {!log.length && <p className="small">Ask about this trip. It cannot pay or book for you.</p>}
        {log.map((entry, i) => (
          <div key={i} className={entry.from === 'you' ? 'said mine' : 'said'}>
            {entry.text && <p>{entry.text}</p>}
            {entry.tips?.map((tip, n) => (
              <div key={n} className="tip">
                <p><b>{tip.title}</b></p>
                {tip.facts && <ul>{tip.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>}
                {/* An older answer is about the trip as it was then. */}
                {tip.action && i === log.length - 1 && <button type="button" className="secondary" disabled={busy || waiting} onClick={() => void act(tip.action!)}>{tip.action.label}</button>}
              </div>
            ))}
          </div>
        ))}
        {waiting && <p className="small">Working on it…</p>}
        <div ref={end} />
      </div>
      <div className="helper-ready">
        {ready.map(({ ask, answer }) => <button key={ask} type="button" disabled={waiting} onClick={() => add({ from: 'you', text: ask }, { from: 'helper', tips: answer() })}>{ask}</button>)}
      </div>
      {typed && (
        <form onSubmit={(e) => void send(e)}>
          <input aria-label="Your question" value={text} maxLength={1000} placeholder="Ask, or say what to change" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="primary" disabled={waiting || !text.trim()}>Send</button>
          <p className="small">What you type and this trip go to Anthropic, whose Claude model answers. It can be wrong. Leave out card and passport numbers.</p>
        </form>
      )}
    </section>
  );
}
