import { useEffect, useState, type FormEvent } from 'react';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Account, AppConfig, SavedSearch, SavedTrip } from '../../shared/types.ts';
import { ApiError, deleteAccount, deleteSearch, getSearches, getTrips } from './api.ts';
import { clockDate, formatDate, formatMoney } from './format.ts';

interface Props {
  account: Account;
  email: AppConfig['email'];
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

function Trips({ trips, onOpen }: { trips: SavedTrip[]; onOpen: (id: string) => void }) {
  return (
    <ul className="saved-list">
      {trips.map((t) => (
        <li key={t.id}>
          <p>
            <b>{t.from} to {t.to}</b>
            <span>
              {formatDate(t.departAt, t)}{t.tripType === 'round-trip' && ', round trip'}, {t.failed ? 'one part is not available' : t.booked === t.parts ? 'all booked' : `${t.booked} of ${t.parts} booked`}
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
export function AccountPage({ account, email, busy, error, onOpenTrip, onSearch, onConfirm, onSignOut, onDeleted, onNewTrip }: Props) {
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
        <section className="journey" aria-labelledby="searches-title">
          <h2 id="searches-title">My searches</h2>
          {!searches ? !failed && <p className="route">Loading…</p> : searches.length === 0 ? <p className="route">Trips you plan while signed in show up here.</p> : (
            <>
              <ul className="saved-list">
                {searches.slice(0, shownAll ? undefined : FEW).map((s) => {
                  const { request: r } = s;
                  const name = `${r.origin.label} to ${r.destination.label}`;
                  return (
                    <li key={s.id}>
                      <p>
                        <b>{name}</b>
                        <span>{day(r.departDate)}{r.returnDate && ` to ${day(r.returnDate)}`}, {partyText(partyOf(r))}</span>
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
