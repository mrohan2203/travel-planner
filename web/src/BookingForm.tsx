import { useId, useState, type FormEvent } from 'react';
import { journeyPrefix } from '../../shared/trip.ts';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Itinerary, Traveler } from '../../shared/types.ts';
import type { FieldError } from './TripForm.tsx';
import { formatTotal, MODE_LABEL } from './format.ts';
import { SaveShare } from './SaveShare.tsx';
import { TrueTotal, type CostChange } from './TrueTotal.tsx';
import { SiteLink } from './sites.tsx';

interface Props {
  itinerary: Itinerary;
  traveler: Traveler;
  onTravelerChange: (t: Traveler) => void;
  /** True when the traveller books on each provider's own site, which asks for these details itself. */
  onOtherSites: boolean;
  /** True when no provider really sells the tickets. */
  simulated: boolean;
  failureSimulation: boolean;
  busy: boolean;
  error: FieldError | null;
  onCosts: (change: CostChange) => void;
  onBook: (simulateFailureSegmentId?: string) => void;
}

export function BookingForm({ itinerary, traveler, onTravelerChange, onOtherSites, simulated, failureSimulation, busy, error, onCosts, onBook }: Props) {
  const id = useId();
  const [failing, setFailing] = useState('');
  const bookable = itinerary.journeys.flatMap((j) =>
    j.segments.filter((s) => s.mode !== 'walk').map((s) => ({ s, name: `${journeyPrefix(j, itinerary.request)}${MODE_LABEL[s.mode]}, ${s.serviceName}` })),
  );
  const site = onOtherSites ? itinerary.firstSite : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onBook(failing || undefined);
  };
  const nameError = error?.field === 'traveler.name' ? error.message : undefined;
  const emailError = error?.field === 'traveler.email' ? error.message : undefined;

  if (!bookable.length) {
    return <aside className="panel"><h2>Nothing to book</h2><p>This trip is a walk, so you can just set off.</p></aside>;
  }
  return (
    <aside className="panel">
      <h2 className="total">{formatTotal(itinerary.totalFare, bookable.map((b) => b.s))}</h2>
      <p>
        Total for {partyText(partyOf(itinerary.request))}, {bookable.length === 1 ? 'one booking' : `${bookable.length} separate bookings`}.
        {!onOtherSites && bookable.length > 1 && ' If one cannot be made, the others are cancelled.'}
      </p>
      <TrueTotal itinerary={itinerary} busy={busy} onChange={onCosts} />
      <p className="small">
        {onOtherSites ? 'You book each one on its own site, where the price can differ. ' : simulated && 'Booking is a simulation, so no tickets are bought. '}
        {itinerary.ratesLink ? <a href={itinerary.ratesLink} target="_blank" rel="noreferrer">{itinerary.ratesNote}</a> : itinerary.ratesNote}.
      </p>
      <form onSubmit={submit} noValidate aria-label={onOtherSites ? 'Book' : 'Traveller details'}>
        {!onOtherSites && <><div className="field">
          <label htmlFor={`${id}-name`}>Traveller name</label>
          <input id={`${id}-name`} autoComplete="name" value={traveler.name} aria-invalid={Boolean(nameError)}
            onChange={(e) => onTravelerChange({ ...traveler, name: e.target.value })} />
          {nameError && <p className="error" role="alert">{nameError}</p>}
        </div>
        <div className="field">
          <label htmlFor={`${id}-email`}>Email</label>
          <input id={`${id}-email`} type="email" autoComplete="email" value={traveler.email} aria-invalid={Boolean(emailError)}
            onChange={(e) => onTravelerChange({ ...traveler, email: e.target.value })} />
          {emailError && <p className="error" role="alert">{emailError}</p>}
        </div></>}
        {failureSimulation && (
          <div className="field demo">
            <label htmlFor={`${id}-fail`}>Test a failed booking</label>
            <select id={`${id}-fail`} value={failing} onChange={(e) => setFailing(e.target.value)}>
              <option value="">Off</option>
              {bookable.map(({ s, name }) => <option key={s.id} value={s.id}>{name}</option>)}
            </select>
          </div>
        )}
        {site
          ? <SiteLink link={site} className="primary" blocked={() => { if (Date.now() < Date.parse(itinerary.expiresAt)) return busy; onBook(); return true; }} onOpen={onBook}>Book trip</SiteLink>
          : <button className="primary" disabled={busy}>{busy ? 'Starting…' : 'Book trip'}</button>}
        {site && <p className="small">Opens {site.site} for the {MODE_LABEL[site.mode].toLowerCase()}{bookable.length > 1 ? ' first. Then come back here for the rest.' : '.'}</p>}
        {error && !nameError && !emailError && <p className="error" role="alert">{error.message}</p>}
      </form>
      <SaveShare itinerary={itinerary} />
    </aside>
  );
}
