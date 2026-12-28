import { useRef, useState } from 'react';
import { costOf } from '../../shared/cost.ts';
import { partyOf, peopleIn } from '../../shared/party.ts';
import type { GeocodeResult, Itinerary, Joiner, Money } from '../../shared/types.ts';
import { AddressField, type AddressFieldHandle } from './AddressField.tsx';
import { ApiError, findJoiner } from './api.ts';
import { formatDate, formatDuration, formatMoney, formatTime, placeName } from './format.ts';

const MOST_JOINERS = 4;
const SEATS_IN_CAB = 4;

/** The cab from the airport to the door for everyone, or undefined when the plan has none. */
function sharedCab({ journeys, request }: Itinerary, joiners: number): { cars: number; total: Money; each: Money } | undefined {
  const { segments } = journeys[0]!;
  const last = segments.findLastIndex((s) => s.mode === 'flight' || s.mode === 'train');
  const ride = segments[last + 1];
  const cab = last < 0 ? undefined : ride?.mode === 'cab' ? ride : ride?.alternative?.mode === 'cab' ? ride.alternative : undefined;
  if (!cab) return undefined;
  const mine = peopleIn(partyOf(request));
  const cost = costOf(cab);
  const perCar = cost.amountMinor / Math.ceil(mine / SEATS_IN_CAB);
  const cars = Math.ceil((mine + joiners) / SEATS_IN_CAB);
  const total = Math.round(perCar * cars);
  return { cars, total: { ...cost, amountMinor: total }, each: { ...cost, amountMinor: Math.round(total / (mine + joiners)) } };
}

/** One message for the whole group, without prices. */
export function groupMessage(itinerary: Itinerary, joiners: Joiner[]): string {
  const { meetPlace: place } = joiners[0]!;
  const time = (at: string) => `${formatTime(at, place)}, ${formatDate(at, place)}`;
  const journey = itinerary.journeys[0]!;
  const mine = journey.segments.findLast((s) => s.mode === 'flight' || s.mode === 'train');
  const people = [{ from: journey.from.label, serviceName: mine?.serviceName ?? 'By road', readyAt: joiners[0]!.meetAt }, ...joiners];
  return [
    `Let’s meet at ${placeName(place)} at about ${time(people.reduce((a, p) => (p.readyAt > a ? p.readyAt : a), ''))}.`,
    ...people.map((p) => `From ${p.from}: ${p.serviceName}, out by about ${time(p.readyAt)}`),
    'Times are local to where we meet. Please check that your flight is on time.',
  ].join('\n');
}

/** People who start elsewhere, on flights that land around when this trip does. */
export function MeetThere({ itinerary }: { itinerary: Itinerary }) {
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [place, setPlace] = useState<GeocodeResult | null>(null);
  const [fieldKey, setFieldKey] = useState(0);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const field = useRef<AddressFieldHandle>(null);

  const add = async () => {
    if (working) return;
    if (!place) {
      if (!field.current?.offer()) setError('Enter where they start.');
      return;
    }
    setWorking(true);
    setError('');
    setSaid('');
    try {
      const { label, lat, lon, countryCode, city } = place;
      const joiner = await findJoiner(itinerary.id, { label, lat, lon, countryCode, city });
      setJoiners((now) => [...now, joiner]);
      setPlace(null);
      setFieldKey((n) => n + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setWorking(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(groupMessage(itinerary, joiners));
      setSaid('Copied. Paste it into your group chat.');
    } catch {
      setSaid('It could not be copied.');
    }
  };

  const journey = itinerary.journeys[0]!;
  const cab = sharedCab(itinerary, joiners.length);
  const all = { ...journey.totalFare, amountMinor: journey.totalFare.amountMinor + joiners.reduce((n, j) => n + j.cost.amountMinor, 0) };
  const waitText = ({ readyAt, meetAt }: Joiner) => {
    const minutes = Math.round((Date.parse(readyAt) - Date.parse(meetAt)) / 60_000);
    return minutes === 0 ? 'Ready when you are' : minutes < 0 ? `They wait ${formatDuration(-minutes)}` : `You wait ${formatDuration(minutes)}`;
  };
  return (
    <section className="best-day meet" aria-label="Meet someone there">
      <h2>Meet someone there</h2>
      <p>Add people who start somewhere else. The app finds each of them a trip that arrives around when you do{itinerary.journeys.length > 1 && ', for the way out'}.</p>
      {joiners.length > 0 && (
        <>
          <ul>
            {joiners.map((j, i) => (
              <li key={`${j.from}${i}`}>
                <div>
                  <p><b>From {j.from}</b></p>
                  <p>{j.serviceName}{j.link && <>. <a href={j.link.url} target="_blank" rel="noreferrer">{j.link.label}<span className="sr-only"> (opens a new tab)</span></a></>}</p>
                  <p className="small">Leaves {formatTime(j.leavesAt, j.leavesFrom)}, {formatDate(j.leavesAt, j.leavesFrom)}. Out at {formatTime(j.readyAt, j.meetPlace)}, {formatDate(j.readyAt, j.meetPlace)}</p>
                </div>
                <p className="day-cost"><b>{formatMoney(j.cost)}</b><span>{waitText(j)}{!j.live && ', estimate'}</span></p>
                <button type="button" className="quiet" aria-label={`Remove the person from ${j.from}`} onClick={() => setJoiners((now) => now.filter((x) => x !== j))}>Remove</button>
              </li>
            ))}
          </ul>
          <dl className="meet-total">
            <div><dt>Everyone’s trip{itinerary.journeys.length > 1 && ', way out'}</dt><dd>{formatMoney(all)}</dd></div>
            {cab && <div><dt>If you share {cab.cars === 1 ? 'one cab' : `${cab.cars} cabs`} to {journey.to.label}</dt><dd>{formatMoney(cab.total)}, or {formatMoney(cab.each)} each</dd></div>}
          </dl>
          <button type="button" className="secondary" onClick={() => void copy()}>Copy plan for the group</button>
        </>
      )}
      {joiners.length < MOST_JOINERS && (
        <div className="meet-add">
          <AddressField key={fieldKey} ref={field} label={joiners.length ? 'Where does the next person start?' : 'Where do they start?'} value={place} onChange={(p) => { setPlace(p); setError(''); }} error={error} />
          <button type="button" className="secondary" disabled={working} onClick={() => void add()}>{working ? 'Finding a trip…' : 'Add'}</button>
        </div>
      )}
      <p className="small" role="status">{said || (working ? 'This takes about 15 seconds.' : 'Each price is for one adult, from their door to where you meet.')}</p>
    </section>
  );
}
