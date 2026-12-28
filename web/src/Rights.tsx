/** What the airline owes when a flight is late or cancelled. The app says what the rules offer and links to them. */
import { mostPaid, owedNow } from '../../shared/rights.ts';
import type { Running } from '../../shared/tripDay.ts';
import type { Journey, Money, PassengerRight, Segment } from '../../shared/types.ts';
import { formatDuration, formatMoney } from './format.ts';

/** Amounts set by law are round, so no cents. */
export const roundMoney = ({ amountMinor, currency }: Money) => formatMoney({ amountMinor, currency }).replace(/[.,]00(?!\d)/, '');
const LAW: Record<PassengerRight['law'], string> = { EU: 'EU rules', UK: 'UK rules', Canada: 'Canadian rules', US: 'US rules' };

/** For the cards that compare flights, in a few words. */
export function rightsInShort(rights: PassengerRight[] | undefined): { text: string; pays: boolean } | undefined {
  if (!rights) return undefined;
  const paying = rights.find((r) => r.pays.length);
  if (paying) return { text: `Late or cancelled: up to ${roundMoney(mostPaid(paying)!)}${paying.onlyFor ? ', some flights' : ''}`, pays: true };
  return { text: rights.length ? 'Late or cancelled: refund only' : 'Late or cancelled: no set payment found', pays: false };
}

const Link = ({ link }: { link: PassengerRight['link'] }) => (
  <a href={link.url} target="_blank" rel="noreferrer">{link.label}<span className="sr-only"> (opens a new tab)</span></a>
);

export function Rights({ journey }: { journey: Journey }) {
  const flights = journey.segments.filter((s) => s.mode === 'flight' && s.rights);
  if (!flights.length) return null;
  const rights = flights.flatMap((f) => f.rights!);
  return (
    <section className="rights" aria-label="If the airline is late or cancels">
      <h3>If the airline is late or cancels</h3>
      {!rights.length && <p>No rule that this app knows sets a payment for this flight. The airline’s own terms apply, so read them before you book.</p>}
      <ul>
        {rights.map((r) => (
          <li key={r.law}>
            <p><b>{LAW[r.law]}</b>{r.onlyFor && <span> only {r.onlyFor.join(', ')}</span>}</p>
            {(r.pays.length > 0 || r.refundAfterMin !== undefined) && (
              <dl>
                {r.pays.map((p) => <div key={p.lateMin}><dt>{formatDuration(p.lateMin)} late</dt><dd>{roundMoney(p.amount)}</dd></div>)}
                {r.refundAfterMin !== undefined && <div><dt>{formatDuration(r.refundAfterMin)} late</dt><dd>Refund</dd></div>}
              </dl>
            )}
            <p className="small">{r.text} <Link link={r.link} /></p>
          </li>
        ))}
      </ul>
      {rights.length > 1 && <p className="small">You can be paid once for the same delay, so claim under the rule that gives most.</p>}
      {rights.length > 0 && <p className="small">The airline that flies the plane decides which rules apply. This is a guide, not legal advice.</p>}
    </section>
  );
}

/** On the day: what the delay or cancellation so far may be worth. */
export function OwedNow({ segments, running }: { segments: Segment[]; running: Running }) {
  const owed = segments.flatMap((s) => owedNow(s, running));
  if (!owed.length) return null;
  return (
    <div className="owed" role="status">
      <h3>What the airline may owe you</h3>
      <ul>
        {owed.map(({ right, amount, refund }) => (
          <li key={right.law}>
            <p><b>{LAW[right.law]}: {[amount && `up to ${roundMoney(amount)} each`, refund && 'your money back if you do not travel'].filter(Boolean).join(', or ')}</b></p>
            <p className="small">{right.text} <Link link={right.link} /></p>
          </li>
        ))}
      </ul>
      <p className="small">Keep your boarding pass and receipts, ask the airline for the cause in writing, and claim from the airline itself, which is free.</p>
    </div>
  );
}
