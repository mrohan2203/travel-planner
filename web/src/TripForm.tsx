import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { MAX_INFANTS, MAX_SEATS, ONE_ADULT, partyOf, partyProblem, partyText, peopleIn, seatsOf } from '../../shared/party.ts';
import { ANY_TIME, cabinOf, CABINS, MAX_LEGS } from '../../shared/trip.ts';
import type { AppConfig, Bags, Cabin, GeocodeResult, Travellers, TripRequest, TripType } from '../../shared/types.ts';
import { AddressField, type AddressFieldHandle } from './AddressField.tsx';

export interface FieldError {
  field?: string;
  message: string;
}

interface Props {
  config: AppConfig;
  busy: boolean;
  error: FieldError | null;
  /** Fills the form in again when it comes back, for example after a re-plan. */
  initial?: TripRequest;
  onSubmit: (request: TripRequest) => void;
}

export const BAGS: [name: string, bags: Bags | undefined][] = [
  ['Small bag only', undefined], ['Cabin bag', { cabin: 1, checked: 0 }], ['Cabin and 1 checked', { cabin: 1, checked: 1 }], ['Cabin and 2 checked', { cabin: 1, checked: 2 }],
];

export const TRIP_TYPES: Record<TripType, string> = { 'round-trip': 'Round trip', 'one-way': 'One way', 'multi-city': 'Multi-city' };

/** One more journey of a multi-city trip. The key keeps each row's own text when another one is removed. */
interface NextLeg { key: number; origin: GeocodeResult | null; destination: GeocodeResult | null; departDate: string }
const samePlace = (a: GeocodeResult | null, b: GeocodeResult | null) => a === b || (a !== null && b !== null && a.lat === b.lat && a.lon === b.lon);

const FIELDS = ['origin', 'destination', 'departDate', 'returnDate', 'travellers'];

const PEOPLE: Record<keyof Travellers, [name: string, about: string]> = { adults: ['Adults', '12 or older'], children: ['Children', '2 to 11 when they fly'], infants: ['Infants', 'Under 2, on an adult’s lap'] };

/** Opens the browser's calendar. Older browsers do not let a page do that. */
const openCalendar = (input: HTMLInputElement | null) => {
  try { input?.showPicker(); } catch { /* The field still takes typing. */ }
};

/** One button that says who is going, and opens a counter for each kind of traveller. */
function TravellersField({ party, problem, onChange }: { party: Travellers; problem?: string; onChange: (party: Travellers) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!field.current!.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); };
  }, [open]);
  const most: Travellers = { adults: MAX_SEATS - party.children, children: MAX_SEATS - party.adults, infants: Math.min(MAX_INFANTS, party.adults) };
  const change = (kind: keyof Travellers, by: number) => {
    const next = { ...party, [kind]: party[kind] + by };
    onChange({ ...next, infants: Math.min(next.infants, next.adults) });
  };
  const all = peopleIn(party);
  return (
    <div className="field travellers" ref={field} onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); button.current!.focus(); } }}>
      <span className="field-name" id={`${id}-name`}>Travellers</span>
      <button ref={button} type="button" className="picker" aria-expanded={open} aria-labelledby={`${id}-name ${id}-value`} aria-describedby={problem} onClick={() => setOpen(!open)}>
        <span id={`${id}-value`}>{all === party.adults ? partyText(party) : `${all} travellers`}</span>
      </button>
      {open && (
        <div className="picker-panel" role="group" aria-labelledby={`${id}-name`}>
          {(Object.keys(PEOPLE) as (keyof Travellers)[]).map((kind) => (
            <div key={kind} className="counter" role="group" aria-label={PEOPLE[kind].join(', ')}>
              <p><b>{PEOPLE[kind][0]}</b><small>{PEOPLE[kind][1]}</small></p>
              <button type="button" aria-label="One fewer" aria-disabled={party[kind] <= (kind === 'adults' ? 1 : 0)} onClick={() => { if (party[kind] > (kind === 'adults' ? 1 : 0)) change(kind, -1); }}>−</button>
              <output>{party[kind]}</output>
              <button type="button" aria-label="One more" aria-disabled={party[kind] >= most[kind]} onClick={() => { if (party[kind] < most[kind]) change(kind, 1); }}>+</button>
            </div>
          ))}
          <button type="button" className="secondary" onClick={() => { setOpen(false); button.current!.focus(); }}>Done</button>
        </div>
      )}
    </div>
  );
}

function localToday(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const asResult = (p?: TripRequest['origin']): GeocodeResult | null => (p ? { ...p, detail: '' } : null);

export function TripForm({ config, busy, error, initial, onSubmit }: Props) {
  const id = useId();
  const [origin, setOrigin] = useState(() => asResult(initial?.origin));
  const [destination, setDestination] = useState(() => asResult(initial?.destination));
  const [tripType, setTripType] = useState<TripType>(initial?.tripType ?? 'one-way');
  const [departDate, setDepartDate] = useState(initial?.departDate ?? '');
  const [returnDate, setReturnDate] = useState(initial?.returnDate ?? '');
  const [bags, setBags] = useState(() => Math.max(0, BAGS.findIndex(([, b]) => b?.cabin === initial?.bags?.cabin && b?.checked === initial?.bags?.checked)));
  const [party, setParty] = useState(() => (initial ? partyOf(initial) : ONE_ADULT));
  const [cabin, setCabin] = useState<Cabin>(() => cabinOf(initial ?? {}));
  const [next, setNext] = useState<NextLeg[]>(() => initial?.more?.map((leg, key) => ({ key, origin: asResult(leg.origin), destination: asResult(leg.destination), departDate: leg.departDate })) ?? []);
  const [currency, setCurrency] = useState(initial?.currency ?? 'USD');
  const [own, setOwn] = useState<Record<string, string>>({});

  const originField = useRef<AddressFieldHandle>(null);
  const destinationField = useRef<AddressFieldHandle>(null);
  const departField = useRef<HTMLInputElement>(null);
  /** True after Plan trip found typed addresses that were not picked, so the next one opens by itself. */
  const offering = useRef(false);

  // A server message shows on its field until the form is checked again.
  const errors: Record<string, string> = error?.field ? { [error.field]: error.message, ...own } : own;
  const roundTrip = tripType === 'round-trip';
  const multi = tripType === 'multi-city';

  /** Drops a field's error as soon as the field changes. */
  const clearing = <T,>(name: string, set: (value: T) => void) => (value: T) => {
    setOwn(({ [name]: _cleared, ...rest }) => rest);
    set(value);
  };

  const newLeg = (origin: GeocodeResult | null): NextLeg => ({ key: Math.max(-1, ...next.map((leg) => leg.key)) + 1, origin, destination: null, departDate: '' });
  const chooseType = (type: TripType) => {
    setTripType(type);
    if (type === 'multi-city' && !next.length) setNext([newLeg(destination)]);
  };
  const changeLeg = (at: number, change: Partial<NextLeg>) => {
    setOwn(({ [`more.${at}`]: _cleared, ...rest }) => rest);
    setNext(next.map((leg, i) => {
      if (i === at) return { ...leg, ...change };
      // The next trip starts where this one ends, unless someone chose another place.
      return i === at + 1 && 'destination' in change && (!leg.origin || samePlace(leg.origin, next[at]!.destination)) ? { ...leg, origin: change.destination! } : leg;
    }));
  };
  const chooseDestination = (value: GeocodeResult | null) => {
    clearing('destination', setDestination)(value);
    setNext(next.map((leg, i) => (i === 0 && (!leg.origin || samePlace(leg.origin, destination)) ? { ...leg, origin: value } : leg)));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: Record<string, string> = {};
    const offered = !origin && originField.current!.offer();
    const offeredNext = !destination && !offered && destinationField.current!.offer();
    offering.current = offered || offeredNext;
    if (!origin) found.origin = offered ? 'Pick the right match.' : 'Enter a start address.';
    if (!destination) found.destination = offeredNext ? 'Pick the right match.' : offered ? 'Then pick the destination.' : 'Enter a destination.';
    if (!departDate) found.departDate = 'Choose a departure date.';
    if (roundTrip && !returnDate) found.returnDate = 'Choose a return date.';
    if (roundTrip && returnDate && returnDate < departDate) found.returnDate = 'The return date is before the departure date.';
    if (multi) {
      let before = departDate;
      next.forEach((leg, i) => {
        const missing = [...(leg.origin ? [] : ['where it starts']), ...(leg.destination ? [] : ['where it goes']), ...(leg.departDate ? [] : ['the date'])];
        if (missing.length) found[`more.${i}`] = `Choose ${missing.join(' and ')}.${leg.origin && leg.destination ? '' : ' Pick each place from the list that opens.'}`;
        else if (leg.departDate < before) found[`more.${i}`] = `This trip leaves before trip ${i + 1}.`;
        before = leg.departDate || before;
      });
    }
    const problem = partyProblem(party);
    if (problem) found.travellers = problem;
    setOwn(found);
    if (Object.keys(found).length) {
      const form = e.currentTarget as HTMLFormElement;
      // The first field that needs something. An address with matches to pick from already has the cursor.
      if (!offering.current) requestAnimationFrame(() => form.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }

    const point = ({ label, lat, lon, countryCode, city }: GeocodeResult) => ({ label, lat, lon, countryCode, city });
    onSubmit({
      origin: point(origin!), destination: point(destination!), tripType, departDate,
      returnDate: roundTrip ? returnDate : undefined, travellers: party, earliestTime: ANY_TIME, ...(cabin === 'economy' ? {} : { cabin }),
      ...(multi ? { more: next.map((leg) => ({ origin: point(leg.origin!), destination: point(leg.destination!), departDate: leg.departDate })) } : {}), ...(BAGS[bags]![1] ? { bags: BAGS[bags]![1] } : {}), currency,
    });
  };

  const chooseOrigin = (value: GeocodeResult | null) => {
    clearing('origin', setOrigin)(value);
    if (value && offering.current && !destination && destinationField.current!.offer()) {
      setOwn((errors) => ({ ...errors, destination: 'Pick the right match.' }));
    } else if (value && !destination) destinationField.current!.focus();
  };
  /** Once both ends are known, the date comes next. */
  const pickDestination = (value: GeocodeResult | null) => {
    chooseDestination(value);
    if (!value || !origin || departDate) return;
    departField.current?.focus();
    openCalendar(departField.current);
  };

  const dateField = (name: 'departDate' | 'returnDate', label: string, value: string, set: (v: string) => void, min: string) => (
    <div className="field date">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input
        id={`${id}-${name}`} ref={name === 'departDate' ? departField : undefined} type="date" value={value} min={min} onClick={(e) => openCalendar(e.currentTarget)} onChange={(e) => clearing(name, set)(e.target.value)}
        aria-invalid={Boolean(errors[name])} aria-describedby={errors[name] ? `${id}-${name}-error` : undefined}
      />
    </div>
  );

  return (
    <form className="trip-form" onSubmit={submit} noValidate aria-label="Plan a trip">
      <fieldset className="trip-type">
        <legend className="sr-only">Trip</legend>
        {(Object.keys(TRIP_TYPES) as TripType[]).map((type) => (
          <label key={type}>
            <input type="radio" name={`${id}-type`} checked={tripType === type} onChange={() => chooseType(type)} />
            <span>{TRIP_TYPES[type]}</span>
          </label>
        ))}
      </fieldset>
      {multi && <h2 className="leg-title">Trip 1</h2>}
      <div className={multi ? 'addresses leg' : 'addresses'}>
        <AddressField label="From" value={origin} ref={originField} onChange={chooseOrigin} error={errors.origin} />
        <button
          type="button" className="swap" aria-label="Swap start and destination" title="Swap"
          disabled={!origin || !destination}
          onClick={() => { setOrigin(destination); chooseDestination(origin); }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v15m0 0-3.5-3.5M7 19l3.5-3.5M17 20V5m0 0-3.5 3.5M17 5l3.5 3.5" /></svg>
        </button>
        <AddressField label="To" value={destination} ref={destinationField} onChange={pickDestination} error={errors.destination} />
        {multi && dateField('departDate', 'Depart', departDate, setDepartDate, localToday())}
      </div>
      {multi && next.map((leg, i) => (
        <section key={leg.key} aria-label={`Trip ${i + 2}`}>
          <h2 className="leg-title">Trip {i + 2}{next.length > 1 && <button type="button" className="quiet" aria-label={`Remove trip ${i + 2}`} onClick={() => { setOwn({}); setNext(next.filter((l) => l !== leg)); }}>Remove</button>}</h2>
          <div className="addresses leg">
            <AddressField label="From" value={leg.origin} onChange={(origin) => changeLeg(i, { origin })} />
            <span aria-hidden="true" />
            <AddressField label="To" value={leg.destination} onChange={(destination) => changeLeg(i, { destination })} />
            <div className="field">
              <label htmlFor={`${id}-leg-${leg.key}`}>Depart</label>
              <input id={`${id}-leg-${leg.key}`} type="date" onClick={(e) => openCalendar(e.currentTarget)} value={leg.departDate} min={next[i - 1]?.departDate || departDate || localToday()} onChange={(e) => changeLeg(i, { departDate: e.target.value })} />
            </div>
          </div>
          {errors[`more.${i}`] && <p className="error" role="alert">{errors[`more.${i}`]}</p>}
        </section>
      ))}
      {multi && next.length < MAX_LEGS - 1 && <button type="button" className="quiet add-leg" onClick={() => setNext([...next, newLeg(next.at(-1)?.destination ?? destination)])}>Add another trip</button>}

      <div className="options">
        {!multi && dateField('departDate', 'Depart', departDate, setDepartDate, localToday())}
        {roundTrip && dateField('returnDate', 'Return', returnDate, setReturnDate, departDate || localToday())}
        <TravellersField party={party} problem={errors.travellers ? `${id}-travellers-error` : undefined} onChange={clearing('travellers', setParty)} />
        <div className="field cabin">
          <label htmlFor={`${id}-cabin`}>Cabin</label>
          <select id={`${id}-cabin`} value={cabin} onChange={(e) => setCabin(e.target.value as Cabin)}>
            {Object.entries(CABINS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </div>
        <div className="field bags">
          <label htmlFor={`${id}-bags`}>{seatsOf(party) > 1 ? 'Bags for each person' : 'Bags'}</label>
          <select id={`${id}-bags`} value={bags} onChange={(e) => setBags(Number(e.target.value))}>
            {BAGS.map(([name], i) => <option key={name} value={i}>{name}</option>)}
          </select>
        </div>
        <div className="field currency">
          <label htmlFor={`${id}-currency`}>Show fares in</label>
          <select id={`${id}-currency`} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {config.currencies.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <button className="primary" disabled={busy}>{busy ? 'Planning…' : 'Plan trip'}</button>
      </div>
      {errors.travellers && <p className="error" id={`${id}-travellers-error`} role="alert">{errors.travellers}</p>}
      {/* Below the row, because a date field is too narrow to hold a sentence. */}
      {(errors.departDate || (roundTrip && errors.returnDate)) && (
        <div className="form-errors">
          {(['departDate', 'returnDate'] as const).map((name) => errors[name] && (name === 'departDate' || roundTrip) && (
            <p key={name} className="error" id={`${id}-${name}-error`} role="alert">{errors[name]}</p>
          ))}
        </div>
      )}
      {error && !(error.field && (FIELDS.includes(error.field) || (multi && error.field.startsWith('more.')))) && <p className="error form-error" role="alert">{error.message}</p>}
    </form>
  );
}
