import { useEffect, useState, type FormEvent } from 'react';
import { goesTo, legsOf } from '../../shared/trip.ts';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Account, AppConfig, PriceWatch, SavedSearch, SavedTrip, TripRequest } from '../../shared/types.ts';
import { ApiError, checkWatches, deleteAccount, deleteSearch, getSearches, getTrips, stopTracking } from './api.ts';
import { clockDate, formatDate, formatMoney } from './format.ts';
import { trackingText } from './PriceTracker.tsx';

interface Props {
  account: Account;
  config: AppConfig;
  watches: PriceWatch[];
  onWatches: (watches: PriceWatch[]) => void;
  /** Opens the flights of a tracked trip. */
  onTracked: (request: TripRequest) => void;
  busy: boolean;
  error: string | null;
  onOpenTrip: (id: string) => void;
  onSearch: (search: SavedSearch) => void;
  onConfirm: () => void;
  onSignOut: () => void;
  onDeleted: () => void;
  onNewTrip: () => void;
}

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
/** Searches for days that are over need a new date before they can be planned. */
export const isPast = ({ request }: SavedSearch) => request.departDate < today();
const day = (date: string) => clockDate(`${date}T12:00`);

const daysOf = (r: TripRequest) => (r.returnDate ? `${day(r.departDate)} to ${day(r.returnDate)}` : legsOf(r).map((leg) => day(leg.departDate)).join(', '));

function Tracked({ watch: { request, first, now, checkedAt }, busy, onOpen, onStop }: { watch: PriceWatch; busy: boolean; onOpen: () => void; onStop: () => void }) {
  const name = `${request.origin.label} to ${goesTo(request)}`;
  const change = now.amountMinor - first.amountMinor;
  return (
    <li>
      <p>
        <b>{name}</b>
        <span>{daysOf(request)}, {partyText(partyOf(request))}</span>
      </p>
      <p className="saved-price">
        {formatMoney(now)}
        <span className={change < 0 ? 'good' : undefined}>{change === 0 ? 'Same as at the start' : `${formatMoney({ ...now, amountMinor: Math.abs(change) })} ${change < 0 ? 'less' : 'more'} than at the start`}</span>
        <span>Checked {new Date(checkedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      </p>
      <button type="button" className="secondary" disabled={busy} aria-label={`See flights: ${name}`} onClick={onOpen}>See flights</button>
      <button type="button" className="quiet" aria-label={`Stop tracking ${name}`} onClick={onStop}>Stop tracking</button>
    </li>
  );
}

function Trips({ trips, onOpen }: { trips: SavedTrip[]; onOpen: (id: string) => void }) {
  return (
    <ul className="saved-list">
      {trips.map((t) => (
        <li key={t.id}>
          <p>
            <b>{t.from} to {t.to}</b>
            <span>
              {formatDate(t.departAt, t)}{t.tripType === 'round-trip' ? ', round trip' : t.tripType === 'multi-city' && ', multi-city'}, {t.test ? 'test booking' : t.failed ? 'one part is not available' : t.booked === t.parts ? 'all booked' : `${t.booked} of ${t.parts} booked`}
            </span>
          </p>
          {t.booked > 0 && <p className="saved-price">{formatMoney(t.total)}</p>}
          <button type="button" className="secondary" onClick={() => onOpen(t.id)} aria-label={`Open ${t.from} to ${t.to}`}>Open</button>
        </li>
      ))}
    </ul>
  );
}

/** Everything saved to the account: tickets, searches, and the account itself. */
export function AccountPage({ account, config, watches, onWatches, onTracked, busy, error, onOpenTrip, onSearch, onConfirm, onSignOut, onDeleted, onNewTrip }: Props) {
  const [trips, setTrips] = useState<SavedTrip[]>();
  const [searches, setSearches] = useState<SavedSearch[]>();
  const [failed, setFailed] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState('');
  const [shownAll, setShownAll] = useState(false);

  useEffect(() => {
    let stopped = false;
    Promise.all([getTrips(), getSearches()]).then(([t, s]) => {
      if (stopped) return;
      setTrips(t);
      setSearches(s);
    }, (e: Error) => { if (!stopped) setFailed(e.message); });
    return () => { stopped = true; };
  }, []);

  /** Prices that are a few hours old are looked up again. The list shows at once with the last ones. */
  const [checking, setChecking] = useState(watches.length > 0);
  useEffect(() => {
    if (!watches.length) return;
    let stopped = false;
    checkWatches().then((fresh) => { if (!stopped) onWatches(fresh); }, () => { /* The last prices stay, with their time. */ }).finally(() => { if (!stopped) setChecking(false); });
    return () => { stopped = true; };
    // Once for each visit.
  }, []);

  const { email } = config;
  const now = Date.now();
  const upcoming = trips?.filter((t) => Date.parse(t.endsAt) >= now) ?? [];
  const past = trips?.filter((t) => Date.parse(t.endsAt) < now).reverse() ?? [];
  const remove = (id?: string) => deleteSearch(id).then(() => setSearches((list) => (id ? list?.filter((s) => s.id !== id) : [])), (e: Error) => setFailed(e.message));
  const erase = (e: FormEvent) => {
    e.preventDefault();
    deleteAccount(password).then(onDeleted, (problem) => setWrong(problem instanceof ApiError ? problem.message : 'Something went wrong. Try again.'));
  };
  const FEW = 8;

  return (
    <div className="columns">
      <div>
        {(failed || error) && <p className="notice" role="alert">{failed || error}</p>}
        <section className="journey" aria-labelledby="trips-title">
          <h2 id="trips-title">My tickets</h2>
          {!trips ? !failed && <p className="route">Loading…</p> : trips.length === 0 ? (
            <p className="route">Nothing here yet. A trip is saved when you press Book trip.</p>
          ) : (
            <>
              <Trips trips={upcoming} onOpen={onOpenTrip} />
              {past.length > 0 && <details open={upcoming.length === 0}><summary>Past trips ({past.length})</summary><Trips trips={past} onOpen={onOpenTrip} /></details>}
            </>
          )}
        </section>
        {config.liveFlights && (
          <section className="journey" aria-labelledby="tracked-title" aria-busy={checking}>
            <h2 id="tracked-title">Tracked prices</h2>
            <p className="route" role="status">{checking ? 'Checking the latest prices…' : watches.length ? trackingText(config, account.confirmed) : 'Turn on “Track this price” beside a list of flights to follow a trip here.'}</p>
            <ul className="saved-list">
              {watches.map((w) => <Tracked key={w.id} watch={w} busy={busy} onOpen={() => onTracked(w.request)} onStop={() => void stopTracking(w.id).then(onWatches, (e: Error) => setFailed(e.message))} />)}
            </ul>
          </section>
        )}
        <section className="journey" aria-labelledby="searches-title">
          <h2 id="searches-title">My searches</h2>
          {!searches ? !failed && <p className="route">Loading…</p> : searches.length === 0 ? <p className="route">Trips you plan while signed in show up here.</p> : (
            <>
              <ul className="saved-list">
                {searches.slice(0, shownAll ? undefined : FEW).map((s) => {
                  const { request: r } = s;
                  const name = `${r.origin.label} to ${goesTo(r)}`;
                  return (
                    <li key={s.id}>
                      <p>
                        <b>{name}</b>
                        <span>{daysOf(r)}, {partyText(partyOf(r))}</span>
                      </p>
                      <p className="saved-price">{formatMoney(s.total)}<span>on {new Date(s.searchedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span></p>
                      <button type="button" className="secondary" disabled={busy} aria-label={`${isPast(s) ? 'Pick new dates' : 'Plan again'}: ${name}`} onClick={() => onSearch(s)}>{isPast(s) ? 'Pick new dates' : 'Plan again'}</button>
                      <button type="button" className="quiet" aria-label={`Remove ${name}`} onClick={() => void remove(s.id)}>Remove</button>
                    </li>
                  );
                })}
              </ul>
              {searches.length > FEW && !shownAll && <button type="button" className="quiet" onClick={() => setShownAll(true)}>Show all {searches.length}</button>}
              <button type="button" className="quiet" onClick={() => void remove()}>Clear all searches</button>
            </>
          )}
        </section>
      </div>
      <aside className="panel">
        <h2>My account</h2>
        <p className="account-email">{account.email}</p>
        {!account.confirmed && email && (
          <div className="notice">
            <p>Confirm this address to have your tickets emailed.</p>
            <button type="button" className="quiet" onClick={onConfirm}>Confirm now</button>
          </div>
        )}
        <button type="button" className="primary" onClick={onNewTrip}>Plan a new trip</button>
        <button type="button" className="secondary" onClick={onSignOut}>Sign out</button>
        {!deleting ? <button type="button" className="quiet" onClick={() => setDeleting(true)}>Delete my account</button> : (
          <form className="delete-account" onSubmit={erase} noValidate>
            <p>This deletes your account, tickets and searches for good. Bookings on other sites stay as they are.</p>
            <div className="field">
              <label htmlFor="delete-password">Password</label>
              <input id="delete-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => { setPassword(e.target.value); setWrong(''); }} aria-invalid={Boolean(wrong)} />
              {wrong && <p className="error" role="alert">{wrong}</p>}
            </div>
            <button className="secondary">Delete my account</button>
            <button type="button" className="quiet" onClick={() => setDeleting(false)}>Keep it</button>
          </form>
        )}
      </aside>
    </div>
  );
}
