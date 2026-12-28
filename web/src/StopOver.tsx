import { useEffect, useRef, useState } from 'react';
import type { Itinerary, Money, Stopover, StopoverFlight, Stopovers, TripRequest } from '../../shared/types.ts';
import { getStopovers } from './api.ts';
import { formatDate, formatMoney, formatTime, placeName } from './format.ts';

const nightsText = (n: number) => `${n} ${n === 1 ? 'night' : 'nights'}`;
const difference = (total: Money, now: Money) => {
  const more = total.amountMinor - now.amountMinor;
  return more === 0 ? 'Same price' : `${formatMoney({ ...now, amountMinor: Math.abs(more) })} ${more > 0 ? 'more' : 'less'}`;
};

function Part({ flight, nth }: { flight: StopoverFlight; nth: string }) {
  return (
    <li>
      <p><b>{nth}: {flight.serviceName}</b> <span>{formatMoney(flight.fare)}</span></p>
      <p>{formatDate(flight.departAt, flight.from)}, {formatTime(flight.departAt, flight.from)} {placeName(flight.from)}</p>
      <p>{formatDate(flight.arriveAt, flight.to)}, {formatTime(flight.arriveAt, flight.to)} {placeName(flight.to)}</p>
      {flight.link && <p><a href={flight.link.url} target="_blank" rel="noreferrer">{flight.link.label}<span className="sr-only"> (opens a new tab)</span></a></p>}
    </li>
  );
}

/** Stays of one to three nights in cities on the way, next to the price of flying straight through. It starts by itself. */
export function StopOver({ itinerary, busy, onChoose }: { itinerary: Itinerary; busy: boolean; onChoose: (request: TripRequest) => void }) {
  const [found, setFound] = useState<Stopovers | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<{ city: string; nights: number }>();
  const latest = useRef(0);
  const load = async () => {
    const mine = ++latest.current;
    setFailed(false);
    const answer = await getStopovers(itinerary.id).catch(() => null);
    if (mine !== latest.current) return;
    setFound(answer);
    setFailed(!answer);
  };
  useEffect(() => {
    void load();
    return () => { latest.current++; };
  }, [itinerary.id]);

  const { request } = itinerary;
  const now = found?.now;
  const stop = found?.stops.find((s) => s.city === picked?.city);
  const stay = stop?.stays.find((s) => s.nights === picked?.nights);
  const place = ({ hub, city, country }: Stopover) => ({ label: `${city}, ${country}`, lat: hub.lat, lon: hub.lon, countryCode: hub.countryCode, city: true });
  const oneWay = ({ returnDate: _back, more: _more, ...rest }: TripRequest): TripRequest => ({ ...rest, tripType: 'one-way' });
  return (
    <section className="best-day stop-over" aria-label="Stay on the way" aria-busy={!found && !failed}>
      <h2>Stay on the way</h2>
      <p role="status">
        {failed ? <>The prices did not load. <button type="button" className="quiet" onClick={() => void load()}>Try again</button></>
          : !found ? 'Checking cities on the way. This takes about 15 seconds.'
            : !found.stops.length ? `No stay with a live price was found${found.unchecked.length ? `, and ${found.unchecked.join(' and ')} could not be checked` : ''}.`
              : now ? `The flight on screen costs ${formatMoney(now)} straight through.` : 'Both flights, on two tickets.'}
      </p>
      {found && found.unchecked.length > 0 && <p><button type="button" className="quiet" onClick={() => { setFound(null); void load(); }}>Try again</button></p>}
      {found && found.stops.length > 0 && (
        <>
          <ul>
            {found.stops.map((s) => (
              <li key={s.city}>
                <p className="day"><b>{s.city}</b><span>{s.country}</span></p>
                <div className="stays">
                  {s.stays.map(({ nights, total }) => {
                    const on = picked?.city === s.city && picked.nights === nights;
                    return (
                      <button key={nights} type="button" className={now && total.amountMinor < now.amountMinor ? 'saves' : undefined} aria-pressed={on} onClick={() => setPicked(on ? undefined : { city: s.city, nights })}>
                        <span>{nightsText(nights)}</span><b>{formatMoney(total)}</b>{now && <span>{difference(total, now)}</span>}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
          {stop && stay && (
            <div className="stay-detail">
              <h3>{nightsText(stay.nights)} in {stop.city}</h3>
              <ol><Part flight={stop.first} nth="First" /><Part flight={stay.onward} nth="Then" /></ol>
              {stop.entry && <p>{stop.entry.text} <a href={stop.entry.link.url} target="_blank" rel="noreferrer">{stop.entry.link.label}<span className="sr-only"> (opens a new tab)</span></a></p>}
              <p>
                <button type="button" className="secondary" disabled={busy} onClick={() => onChoose({ ...oneWay(request), destination: place(stop) })}>Plan the trip to {stop.city}</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => onChoose({ ...oneWay(request), origin: place(stop), departDate: dateAt(stay.onward) })}>Plan the trip from {stop.city}</button>
              </p>
            </div>
          )}
          <p className="small"><span className="quote live">Live price</span> from {found.source}, flights only, for everyone travelling. These are two tickets, so each has its own change and refund rules. Hotels and rides in the city are extra.{found.unchecked.length > 0 && ` ${found.unchecked.join(' and ')} could not be checked.`}</p>
        </>
      )}
    </section>
  );
}

const dateAt = (flight: StopoverFlight) => new Date(flight.departAt).toLocaleDateString('en-CA', { timeZone: flight.from.timeZone });
