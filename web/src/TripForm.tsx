import { useId, useRef, useState, type FormEvent } from 'react';
import { MAX_INFANTS, MAX_SEATS, ONE_ADULT, partyOf, partyProblem, seatsOf } from '../../shared/party.ts';
import type { AppConfig, Bags, GeocodeResult, Travellers, TripRequest, TripType } from '../../shared/types.ts';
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

const FIELDS = ['origin', 'destination', 'departDate', 'returnDate', 'travellers'];

const PEOPLE: Record<keyof Travellers, string> = { adults: 'Adults', children: 'Children, 2 to 11', infants: 'Infants, under 2' };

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
  const [earliestTime, setEarliestTime] = useState(initial?.earliestTime ?? '08:00');
  const [arriving, setArriving] = useState(Boolean(initial?.arriveBy));
  const [arriveBy, setArriveBy] = useState(initial?.arriveBy ?? '10:00');
  const [bags, setBags] = useState(() => Math.max(0, BAGS.findIndex(([, b]) => b?.cabin === initial?.bags?.cabin && b?.checked === initial?.bags?.checked)));
  const [party, setParty] = useState(() => (initial ? partyOf(initial) : ONE_ADULT));
  const [currency, setCurrency] = useState(initial?.currency ?? 'USD');
  const [own, setOwn] = useState<Record<string, string>>({});

  const originField = useRef<AddressFieldHandle>(null);
  const destinationField = useRef<AddressFieldHandle>(null);
  /** True after Plan trip found typed addresses that were not picked, so the next one opens by itself. */
  const offering = useRef(false);

  // A server message shows on its field until the form is checked again.
  const errors: Record<string, string> = error?.field ? { [error.field]: error.message, ...own } : own;
  const roundTrip = tripType === 'round-trip';

  /** Drops a field's error as soon as the field changes. */
  const clearing = <T,>(name: string, set: (value: T) => void) => (value: T) => {
    setOwn(({ [name]: _cleared, ...rest }) => rest);
    set(value);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: Record<string, string> = {};
    const offered = !origin && originField.current!.offer();
    const offeredNext = !destination && !offered && destinationField.current!.offer();
    offering.current = offered || offeredNext;
    if (!origin) found.origin = offered ? 'Pick the right match.' : 'Enter a start address.';
    if (!destination) found.destination = offeredNext ? 'Pick the right match.' : offered ? 'Then pick the destination.' : 'Enter a destination.';
    if (!departDate) found.departDate = arriving ? 'Choose the day to be there.' : 'Choose a departure date.';
    if (roundTrip && !returnDate) found.returnDate = 'Choose a return date.';
    if (roundTrip && returnDate && returnDate < departDate) found.returnDate = `The return date is before the ${arriving ? 'day you arrive' : 'departure date'}.`;
    const problem = partyProblem(party);
    if (problem) found.travellers = problem;
    setOwn(found);
    if (Object.keys(found).length) return;

    const point = ({ label, lat, lon, countryCode, city }: GeocodeResult) => ({ label, lat, lon, countryCode, city });
    onSubmit({
      origin: point(origin!), destination: point(destination!), tripType, departDate,
      returnDate: roundTrip ? returnDate : undefined, travellers: party, earliestTime: earliestTime || '08:00', ...(arriving ? { arriveBy: arriveBy || '10:00' } : {}), ...(BAGS[bags]![1] ? { bags: BAGS[bags]![1] } : {}), currency,
    });
  };

  const chooseOrigin = (value: GeocodeResult | null) => {
    clearing('origin', setOrigin)(value);
    if (value && offering.current && !destination && destinationField.current!.offer()) {
      setOwn((errors) => ({ ...errors, destination: 'Pick the right match.' }));
    }
  };

  const dateField = (name: 'departDate' | 'returnDate', label: string, value: string, set: (v: string) => void, min: string) => (
    <div className="field">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input
        id={`${id}-${name}`} type="date" value={value} min={min} onChange={(e) => clearing(name, set)(e.target.value)}
        aria-invalid={Boolean(errors[name])} aria-describedby={errors[name] ? `${id}-${name}-error` : undefined}
      />
    </div>
  );

  const people = (kind: keyof Travellers, least: number, most: number, one: string, many: string) => (
    <select aria-label={PEOPLE[kind]} value={party[kind]} onChange={(e) => clearing('travellers', setParty)({ ...party, [kind]: Number(e.target.value) })}>
      {Array.from({ length: most + 1 - least }, (_, i) => i + least).map((n) => <option key={n} value={n}>{n} {n === 1 ? one : many}</option>)}
    </select>
  );

  return (
    <form className="trip-form" onSubmit={submit} noValidate aria-label="Plan a trip">
      <div className="addresses">
        <AddressField label="From" value={origin} ref={originField} onChange={chooseOrigin} error={errors.origin} />
        <button
          type="button" className="swap" aria-label="Swap start and destination" title="Swap"
          disabled={!origin || !destination}
          onClick={() => { setOrigin(destination); setDestination(origin); }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v15m0 0-3.5-3.5M7 19l3.5-3.5M17 20V5m0 0-3.5 3.5M17 5l3.5 3.5" /></svg>
        </button>
        <AddressField label="To" value={destination} ref={destinationField} onChange={clearing('destination', setDestination)} error={errors.destination} />
      </div>

      <div className="options">
        <fieldset className="field trip-type">
          <legend>Trip</legend>
          <div className="switch">
            {(['one-way', 'round-trip'] as const).map((type) => (
              <label key={type}>
                <input type="radio" name="trip-type" checked={tripType === type} onChange={() => setTripType(type)} />
                <span>{type === 'one-way' ? 'One way' : 'Round trip'}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {dateField('departDate', arriving ? 'Be there on' : 'Depart', departDate, setDepartDate, localToday())}
        <div className="field when">
          <label htmlFor={`${id}-when`}>Time</label>
          <div className="when-input">
            <select id={`${id}-when`} value={arriving ? 'arrive' : 'leave'} onChange={(e) => setArriving(e.target.value === 'arrive')}>
              <option value="leave">Leave after</option>
              <option value="arrive">Be there by</option>
            </select>
            <input
              type="time" aria-label={arriving ? 'Be there by, local time at the destination' : 'Leave after'} value={arriving ? arriveBy : earliestTime}
              onChange={(e) => (arriving ? setArriveBy : setEarliestTime)(e.target.value)}
            />
          </div>
        </div>
        {roundTrip && dateField('returnDate', 'Return', returnDate, setReturnDate, departDate || localToday())}
        {roundTrip && arriving && (
          <div className="field">
            <label htmlFor={`${id}-time`}>Return after</label>
            <input id={`${id}-time`} type="time" value={earliestTime} onChange={(e) => setEarliestTime(e.target.value)} />
          </div>
        )}
        <fieldset className="field travellers" aria-describedby={errors.travellers ? `${id}-travellers-error` : undefined}>
          <legend>Travellers</legend>
          <div className="when-input">
            {people('adults', 1, MAX_SEATS, 'adult', 'adults')}
            {people('children', 0, MAX_SEATS - 1, 'child', 'children')}
            {people('infants', 0, MAX_INFANTS, 'infant', 'infants')}
          </div>
        </fieldset>
        <div className="field bags">
          <label htmlFor={`${id}-bags`}>{seatsOf(party) > 1 ? 'Bags for each person' : 'Bags'}</label>
          <select id={`${id}-bags`} value={bags} onChange={(e) => setBags(Number(e.target.value))}>
            {BAGS.map(([name], i) => <option key={name} value={i}>{name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-currency`}>Show fares in</label>
          <select id={`${id}-currency`} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {config.currencies.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <button className="primary" disabled={busy}>{busy ? 'Planning…' : 'Plan trip'}</button>
      </div>
      {party.children + party.infants > 0 && <p className="hint">Children are 2 to 11 when they fly. Infants are under 2 and sit on an adult’s lap.</p>}
      {errors.travellers && <p className="error" id={`${id}-travellers-error`} role="alert">{errors.travellers}</p>}
      {/* Below the row, because a date field is too narrow to hold a sentence. */}
      {(errors.departDate || (roundTrip && errors.returnDate)) && (
        <div className="form-errors">
          {(['departDate', 'returnDate'] as const).map((name) => errors[name] && (name === 'departDate' || roundTrip) && (
            <p key={name} className="error" id={`${id}-${name}-error`} role="alert">{errors[name]}</p>
          ))}
        </div>
      )}
      {error && !(error.field && FIELDS.includes(error.field)) && <p className="error form-error" role="alert">{error.message}</p>}
    </form>
  );
}
