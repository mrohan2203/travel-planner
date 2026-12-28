import { useId, useState, type FormEvent } from 'react';
import { priceLines } from '../../shared/cost.ts';
import { partyOf, partyText } from '../../shared/party.ts';
import { readCard, spaced, TEST_CARDS, type CardProblems, type TestCardId, type TypedCard } from '../../shared/testCards.ts';
import type { Itinerary, Money, Segment } from '../../shared/types.ts';
import { formatDate, formatMoney, formatTime, MODE_LABEL, placeName, QUOTE_LABEL } from './format.ts';
import { ModeIcon } from './JourneyView.tsx';
import type { FieldError } from './TripForm.tsx';

interface Props {
  itinerary: Itinerary;
  /** Where the emails go. Undefined until the traveller has signed in. */
  email?: string;
  /** Emails are saved as files, because no mail server is set up. */
  outbox: boolean;
  busy: boolean;
  error: FieldError | null;
  onClearError: () => void;
  onBack: () => void;
  onPay: (name: string, card: TestCardId) => void;
}

const addUp = (amounts: Money[], currency: string): Money => ({ currency, amountMinor: amounts.reduce((total, a) => total + a.amountMinor, 0) });

/** Any month in the future works, so the example is always one. */
const exampleExpiry = () => `12/${String((new Date().getFullYear() + 2) % 100).padStart(2, '0')}`;

/** What is being paid for, with where each price comes from. */
function Summary({ itinerary }: { itinerary: Itinerary }) {
  const { currency } = itinerary.request;
  const segments = itinerary.journeys.flatMap((j) => j.segments).filter((s) => s.mode !== 'walk');
  const fees = priceLines(itinerary).filter((l) => !l.source);
  const live = (s: Segment) => s.quote.kind === 'live' || s.quote.kind === 'entered';
  const fare = (list: Segment[]) => addUp(list.map((s) => s.fareInDisplayCurrency), currency);
  const [fixed, rough] = [segments.filter(live), segments.filter((s) => !live(s))];
  return (
    <section className="checkout-summary" aria-labelledby="summary-title">
      <h2 id="summary-title">Your trip</h2>
      <p className="route">{partyText(partyOf(itinerary.request))}, {formatDate(itinerary.journeys[0]!.departAt, itinerary.journeys[0]!.from)}</p>
      <ul>
        {segments.map((s) => {
          const bags = s.facts?.find((f) => f.label === 'Bags')?.value;
          return (
            <li key={s.id} className={s.mode}>
              <ModeIcon mode={s.mode} />
              <div>
                <h3>{MODE_LABEL[s.mode]} <span>{s.serviceName}</span></h3>
                <p>{placeName(s.from)} to {placeName(s.to)}</p>
                <p>{formatDate(s.departAt, s.from)}, {formatTime(s.departAt, s.from)}</p>
                {s.mode === 'flight' && bags && <p>{bags}</p>}
              </div>
              <p className="fare">{formatMoney(s.fareInDisplayCurrency)}<span className={`quote ${s.quote.kind}`} title={s.quote.note}>{QUOTE_LABEL[s.quote.kind]}</span></p>
            </li>
          );
        })}
      </ul>
      <dl>
        {fixed.length > 0 && rough.length > 0 && (
          <>
            <div><dt>Prices found live</dt><dd>{formatMoney(fare(fixed))}</dd></div>
            <div><dt>Published rates and estimates</dt><dd>{formatMoney(fare(rough))}</dd></div>
          </>
        )}
        {fees.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{formatMoney(f.amount)}</dd></div>)}
        <div className="grand"><dt>Grand total</dt><dd>{formatMoney(itinerary.totalFare)}</dd></div>
      </dl>
    </section>
  );
}

/** A payment page that takes test cards only. The number is checked here and is never sent. */
export function CheckoutView({ itinerary, email, outbox, busy, error, onClearError, onBack, onPay }: Props) {
  const id = useId();
  const [name, setName] = useState('');
  const [typed, setTyped] = useState<TypedCard>({ number: '', expiry: '', code: '' });
  const [problems, setProblems] = useState<CardProblems & { name?: string }>({});
  const change = (part: Partial<TypedCard>) => {
    setTyped((now) => ({ ...now, ...part }));
    setProblems((now) => ({ ...now, ...Object.fromEntries(Object.keys(part).map((k) => [k, undefined])) }));
    onClearError();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const read = readCard(typed);
    const missing = name.trim() ? {} : { name: 'Enter a name.' };
    if ('problems' in read || missing.name) return setProblems({ ...('problems' in read ? read.problems : {}), ...missing });
    onPay(name.trim(), read.card.id);
  };
  const numberProblem = problems.number ?? (error?.field === 'number' ? error.message : undefined);
  // Browsers must not offer to fill in a saved card, so these fields do not say what they are to the browser.
  const field = (key: string, label: string, value: string, problem: string | undefined, onChange: (value: string) => void, more: { placeholder?: string; numeric?: boolean; max?: number } = {}) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input
        id={`${id}-${key}`} name={`test-${key}`} autoComplete="off" data-1p-ignore data-lpignore="true" inputMode={more.numeric ? 'numeric' : undefined} placeholder={more.placeholder} maxLength={more.max}
        value={value} aria-invalid={Boolean(problem)} aria-describedby={problem ? `${id}-${key}-problem` : undefined} onChange={(e) => onChange(e.target.value)}
      />
      {problem && <p className="error" id={`${id}-${key}-problem`} role="alert">{problem}</p>}
    </div>
  );
  return (
    <div className="checkout">
      <button type="button" className="quiet back" disabled={busy} onClick={onBack}>Back to the trip</button>
      <div className="columns">
        <Summary itinerary={itinerary} />
        <aside className="panel">
          <h2 tabIndex={-1}>Simulated payment</h2>
          <p className="notice"><b>Do not type a real card.</b> Nothing is charged, and no ticket or ride is booked.</p>
          <form onSubmit={submit} noValidate aria-label="Simulated payment">
            {field('name', 'Traveller name', name, problems.name, (v) => { setName(v); setProblems((now) => ({ ...now, name: undefined })); }, { max: 100 })}
            {field('number', 'Test card number', typed.number, numberProblem, (v) => change({ number: spaced(v) }), { numeric: true, placeholder: spaced(TEST_CARDS[0].number) })}
            <div className="card-row">
              {field('expiry', 'Expiry', typed.expiry, problems.expiry, (v) => change({ expiry: v.replace(/[^\d/]/g, '').replace(/^(\d{2})(\d)/, '$1/$2') }), { numeric: true, placeholder: 'MM/YY', max: 5 })}
              {field('code', 'Security code', typed.code, problems.code, (v) => change({ code: v.replace(/\D/g, '') }), { numeric: true, placeholder: '123', max: 3 })}
            </div>
            <div className="test-cards">
              <p id={`${id}-cards`}>Fill in a test card</p>
              <ul aria-labelledby={`${id}-cards`}>
                {TEST_CARDS.map((c) => (
                  <li key={c.id}><button type="button" className="quiet" disabled={busy} onClick={() => change({ number: spaced(c.number), expiry: exampleExpiry(), code: '123' })}>
                    {c.brand}, {c.outcome}<code>{spaced(c.number)}</code>
                  </button></li>
                ))}
              </ul>
            </div>
            <button className="primary" disabled={busy}>{busy ? 'Paying and booking…' : `Pay ${formatMoney(itinerary.totalFare)} as a test`}</button>
            {error && error.field !== 'number' && <p className="error" role="alert">{error.message}</p>}
          </form>
          <p className="small">{outbox ? 'Email is not set up, so the emails are saved in data/outbox.' : email ? `The confirmation and tickets go to ${email}.` : 'You sign in when you press Pay, so that the confirmation and tickets have an address to go to.'}</p>
        </aside>
      </div>
    </div>
  );
}
