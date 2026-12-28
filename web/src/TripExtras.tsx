/** What sets a door-to-door plan apart: when to leave, how late each step can run, and what the traveller's time is worth. */
import { useId } from 'react';
import { wholeTrip } from '../../shared/cost.ts';
import type { BorderNote, FlightOption, Journey, Money, StopCheck } from '../../shared/types.ts';
import { formatDate, formatDuration, formatMoney, formatTime, placeName, QUOTE_LABEL } from './format.ts';

/**
 * Shows the "An hour of my time is worth" slider and the "Best for you" label.
 * Switched off on 27 December 2026. While off, every trip counts an hour at
 * DEFAULT_HOUR_USD. Set to true to bring both back.
 */
export const TIME_WORTH_ON: boolean = false;
export const DEFAULT_HOUR_USD = 40;
export const MAX_HOUR_USD = 200;

/** Lets the traveller set what an hour is worth. Money is shown in the trip's currency. */
export interface HourValue {
  usd: number;
  /** Units of the trip's currency per US dollar. */
  rate: number;
  onChange: (usd: number) => void;
}

/** The time to walk out of the door, for a trip that must arrive by a set time. */
export function LeaveBy({ journey }: { journey: Journey }) {
  const { arriveBy, departAt, arriveAt, from, to, segments } = journey;
  if (!arriveBy) return null;
  const early = Math.round((Date.parse(arriveBy) - Date.parse(arriveAt)) / 60_000);
  // From an airport or a bare city name, the first thing to leave is the flight or train itself.
  const atHub = segments[0]!.mode === 'flight' || segments[0]!.mode === 'train';
  const start = atHub ? segments[0]!.from : from;
  return (
    <div className="leave-by">
      <p><span>{atHub ? 'Flight or train leaves' : 'Leave by'}</span><b>{formatTime(departAt, start)}</b><span>{formatDate(departAt, start)}, {placeName(start)}</span></p>
      <p><span>You arrive</span><b>{formatTime(arriveAt, to)}</b><span>{formatDate(arriveAt, to)}, {early > 0 ? `${formatDuration(early)} early` : 'just in time'}</span></p>
      <p><span>Be there by</span><b>{formatTime(arriveBy, to)}</b><span>{formatDate(arriveBy, to)}, {to.label}</span></p>
    </div>
  );
}

const spare = (minutes: number) => (minutes < 0 ? `${formatDuration(-minutes)} short` : `${formatDuration(minutes)} to spare`);

/** How late each step can run, and the next flight for a traveller who misses theirs. */
export function RunsLate({ journey }: { journey: Journey }) {
  const { lateChecks: checks, backup, arriveBy, to, segments } = journey;
  const flies = segments.some((s) => s.mode === 'flight');
  if (!checks?.length && !flies) return null;
  const late = backup && arriveBy ? Math.round((Date.parse(backup.arriveAt) - Date.parse(arriveBy)) / 60_000) : 0;
  return (
    <section className="runs-late" aria-label="If it runs late">
      <h3>If it runs late</h3>
      {checks && checks.length > 0 && (
        <ul>
          {checks.map((c) => (
            <li key={c.kind + c.label} className={c.tight ? 'tight' : undefined}>
              <span>{c.label}</span>
              <b>{spare(c.spareMin)}{c.tight && <em>Tight</em>}</b>
            </li>
          ))}
        </ul>
      )}
      {flies && (backup ? (
        <div className="backup">
          <h4>Next flight if you miss yours</h4>
          <p><b>{backup.serviceName}</b></p>
          <p>Leaves {formatTime(backup.departAt, backup.from)}, {formatDate(backup.departAt, backup.from)}, {placeName(backup.from)}</p>
          <p>There by {formatTime(backup.arriveAt, to)}, {formatDate(backup.arriveAt, to)}{late > 0 && <strong> ({formatDuration(late)} too late)</strong>}</p>
          <p>New ticket {formatMoney(backup.fareInDisplayCurrency)} <span className={`quote ${backup.quote.kind}`}>{QUOTE_LABEL[backup.quote.kind]}</span></p>
        </div>
      ) : (
        <div className="backup"><h4>Next flight if you miss yours</h4><p>None found that day or the next.</p></div>
      ))}
      <details>
        <summary>How this is worked out</summary>
        <ul>
          <li>Usual limits: bag drop closes 60 min before an international flight and 45 min before a domestic one, and a change of plane needs as long, or 2 h with separate tickets. Your airline's can differ.</li>
          <li>These are gaps in the plan, not a forecast of delays.</li>
          {flies && <li>If a delay makes you miss a change on one ticket, the airline normally rebooks you. The new ticket price is for missing the first flight.</li>}
        </ul>
      </details>
    </section>
  );
}

const minorPerUnit = (currency: string) => 10 ** new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!;

/** Cost with the hours counted as money, in units of the display currency. */
export const costWithTime = (minutes: number, money: Money, { usd, rate }: Pick<HourValue, 'usd' | 'rate'>): number =>
  money.amountMinor / minorPerUnit(money.currency) + (minutes / 60) * usd * rate;

/** The flight whose whole trip costs least once time is counted as money. */
export function bestForTime(options: FlightOption[], value: Pick<HourValue, 'usd' | 'rate'>): FlightOption {
  const cost = (o: FlightOption) => {
    const { minutes, money } = wholeTrip(o.segments);
    return costWithTime(minutes, money, value);
  };
  return options.reduce((best, o) => (cost(o) < cost(best) ? o : best));
}

export function TimeWorth({ options, value }: { options: FlightOption[]; value: HourValue }) {
  const id = useId();
  const { currency } = wholeTrip(options[0]!.segments).money;
  const hour = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value.usd * value.rate);
  const best = wholeTrip(bestForTime(options, value).segments);
  const cheapest = options.map((o) => wholeTrip(o.segments)).reduce((a, b) => (b.money.amountMinor < a.money.amountMinor ? b : a));
  const extra = best.money.amountMinor - cheapest.money.amountMinor;
  return (
    <div className="time-worth">
      <label htmlFor={id}>An hour of my time is worth <b>{hour}</b></label>
      <input id={id} type="range" min={0} max={MAX_HOUR_USD} step={5} value={value.usd} aria-valuetext={hour} onChange={(e) => value.onChange(Number(e.target.value))} />
      <p role="status">
        {extra > 0
          ? `Best for you costs ${formatMoney({ currency, amountMinor: extra })} more than the cheapest trip and saves ${formatDuration(cheapest.minutes - best.minutes)}.`
          : 'Best for you is the cheapest trip, door to door.'}
      </p>
    </div>
  );
}

/** What is awkward about a change of plane, in a few words each. */
export const stopWarnings = ({ overnight, separateTickets, border }: StopCheck): string[] => [
  ...(overnight ? ['Overnight wait'] : []), ...(separateTickets ? ['May be separate tickets'] : []), ...(border ? ['Check transit visa'] : []),
];

const Official = ({ link }: { link: BorderNote['link'] }) => (
  <a href={link.url} target="_blank" rel="noreferrer">{link.label}<span className="sr-only"> (opens a new tab)</span></a>
);

/** Changes of plane and borders to check before booking. The app points to the rules and never decides them. */
export function ChangesAndBorders({ journey }: { journey: Journey }) {
  const flights = journey.segments.filter((s) => s.mode === 'flight');
  const stops = flights.flatMap((s) => s.stops ?? []);
  const entry = flights.at(-1)?.entry;
  if (!stops.length && !entry) return null;
  return (
    <section className="borders" aria-label="Changes and borders">
      <h3>{stops.length ? 'Changes and borders' : 'Borders'}</h3>
      <ul>
        {stops.map((s) => (
          <li key={s.code}>
            <p><b>{s.airport} ({s.code}), {s.country}</b> <span>{formatDuration(s.minutes)}</span></p>
            {s.city && <p><em className="good">Time to see {s.city.name}.</em> About {formatDuration(s.city.minutes)} there in the daytime, with the rides, passport control and check-in taken off. You need to be allowed into {s.country}. Ask the airline if your bags stay checked in.</p>}
            {s.overnight && <p><em>Overnight wait.</em> Check that the airport stays open, or book a hotel.</p>}
            {s.separateTickets && <p><em>May be separate tickets.</em> You may have to collect your bags and check in again, and nobody has to rebook you. Ask who helps if you miss the second flight.</p>}
            {s.border && <p><em>Check transit visa.</em> {s.border.text} <Official link={s.border.link} /></p>}
          </li>
        ))}
        {entry && <li><p><b>On arrival</b></p><p>{entry.text} <Official link={entry.link} /></p></li>}
      </ul>
      {stops.length > 0 && <p className="small">Terminals are not known yet, so check whether you change terminal.</p>}
    </section>
  );
}
