import { Fragment, type ReactNode } from 'react';
import type { Fact, FlightLeg, FlightOption, Itinerary, Journey, Mode, Place, PricedOffer, Segment } from '../../shared/types.ts';
import { AirlineLine, FlightPrices, type FlightPriceActions } from './FlightPrices.tsx';
import { FlightGuide } from './FlightGuide.tsx';
import { wholeTrip } from '../../shared/cost.ts';
import { journeyName } from '../../shared/trip.ts';
import { Rights, rightsInShort } from './Rights.tsx';
import { bestForTime, ChangesAndBorders, LeaveBy, RunsLate, stopWarnings, TIME_WORTH_ON, TimeWorth, type HourValue } from './TripExtras.tsx';
import { clockDate, clockTime, FLIGHT_LABEL, formatDate, formatDuration, formatKm, formatMoney, formatTime, formatTotal, MODE_LABEL, placeName, QUOTE_LABEL, stopsLabel, TIMING_LABEL, zoneName } from './format.ts';

const ICONS: Record<Mode, ReactNode> = {
  walk: <path d="M13 4.5a1 1 0 1 0 0-.01M12.5 8 10 13l3 2.5V20M10.5 13.5 8 20M12.5 8l3 3.5h2.5M12 8 8.5 9.5 8 12.5" />,
  cab: <path d="M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v2.5M17 16v2.5M10 7V4.5h4V7" />,
  transit: <path d="M6 5h12v11H6zM6 11h12M8.5 16v3M15.5 16v3M9 13.5h.01M15 13.5h.01" />,
  train: <path d="M8 4h8l2 5v7H6V9zM6 11h12M8 16l-2.5 4M16 16l2.5 4M9 13.5h.01M15 13.5h.01" />,
  flight: <path d="M12 3c1 0 1.5 1.5 1.5 3v4l7 4v2l-7-2v4l2 1.5V21L12 20l-3.5 1v-1.5l2-1.5v-4l-7 2v-2l7-4V6c0-1.5.5-3 1.5-3z" />,
};

export const ModeIcon = ({ mode }: { mode: Mode }) => (
  <span className={`mode-icon ${mode}`} aria-hidden="true"><svg viewBox="0 0 24 24">{ICONS[mode]}</svg></span>
);

interface Props {
  journey: Journey;
  /** Extra content for a segment, such as its booking status. */
  renderExtra?: (segment: Segment) => ReactNode;
  /** Changes a segment over to its alternative. Left out once the trip is booked. */
  onSwitch?: (segmentId: string) => void;
  /** Changes the journey over to another flight. Left out once the trip is booked. */
  onFlight?: (flightOptionId: string) => void;
  /** Opens the list of every flight found. */
  onAllFlights?: () => void;
  /** Left out where prices can no longer change. */
  prices?: FlightPriceActions;
  hourValue?: HourValue;
  /** The whole trip, for the guide to the flight. */
  itinerary: Itinerary;
  busy?: boolean;
}

export function JourneyView({ journey, renderExtra, onSwitch, onFlight, onAllFlights, prices, hourValue, itinerary, busy }: Props) {
  const { segments, from, to } = journey;
  const walking = segments.every((s) => s.mode === 'walk');
  return (
    <section className="journey" aria-label={`${journeyName(journey.direction, itinerary.request)} journey`}>
      <header>
        <h2>{journeyName(journey.direction, itinerary.request)}</h2>
        <p className="route">{from.label} to {to.label}</p>
        <p className="journey-total">
          <strong>{formatDuration(journey.durationMin)}</strong>
          <strong>{walking ? 'Free' : formatTotal(journey.totalFare, segments)}</strong>
        </p>
      </header>
      {journey.notices.map((n) => <p className="notice" key={n}>{n}</p>)}
      <LeaveBy journey={journey} />
      <TimeStrip journey={journey} />
      <ol className="line">
        {segments.map((segment, i) => (
          <SegmentRow
            key={segment.id} segment={segment} previous={segments[i - 1]} first={i === 0} last={i === segments.length - 1}
            extra={renderExtra?.(segment)} onSwitch={onSwitch} busy={busy}
            choices={segment.mode === 'flight' && onFlight && journey.flightOptions && (
              <FlightChoices options={journey.flightOptions} selectedId={journey.flightOptionId} onFlight={onFlight} prices={prices} hourValue={hourValue} busy={busy} listed={journey.flightList?.length} onAll={onAllFlights} />
            )}
            compare={segment.mode === 'flight' && prices && <FlightPrices key={segment.offerId} flight={segment} actions={prices} busy={busy} />}
          />
        ))}
      </ol>
      <FlightGuide journey={journey} itinerary={itinerary} />
      <ChangesAndBorders journey={journey} />
      <RunsLate journey={journey} />
      <Rights journey={journey} />
    </section>
  );
}

/** One bar for the whole journey, split by how the time is spent. */
function TimeStrip({ journey }: { journey: Journey }) {
  const parts = journey.segments.flatMap((s) => [
    ...(s.before ? [{ key: `${s.id}-gap`, kind: 'gap', minutes: s.before.minutes, name: s.before.label }] : []),
    { key: s.id, kind: s.mode, minutes: s.durationMin, name: MODE_LABEL[s.mode] },
  ]);
  const summary = parts.map((p) => `${p.name} ${formatDuration(p.minutes)}`).join(', ');
  return (
    <div className="strip" role="img" aria-label={`Time used: ${summary}`}>
      {parts.map((p) => <span key={p.key} className={p.kind} style={{ flexGrow: p.minutes }} title={`${p.name}, ${formatDuration(p.minutes)}`}>{p.kind in ICONS && <svg viewBox="0 0 24 24">{ICONS[p.kind as Mode]}</svg>}</span>)}
    </div>
  );
}

function Stop({ iso, place, showDate }: { iso: string; place: Place; showDate: boolean }) {
  return (
    <div className="stop">
      <time dateTime={iso}>{formatTime(iso, place)}</time>
      <div>
        <p className="stop-name">{placeName(place)}</p>
        <p className="stop-zone">{showDate && <b>{formatDate(iso, place)}, </b>}{zoneName(iso, place)}</p>
      </div>
    </div>
  );
}

/** One flight as labelled facts: number, aircraft, both airports with their own clock times, and the length. */
function Flight({ leg }: { leg: FlightLeg }) {
  const nextDay = leg.arriveLocal.slice(0, 10) !== leg.departLocal.slice(0, 10);
  return (
    <li className="flight-leg">
      <h4>{leg.airline}{leg.number && <span className="flight-number">{leg.number}</span>}</h4>
      <dl className="facts">
        <div className="wide">
          <dt>Departs</dt>
          <dd><b>{clockTime(leg.departLocal)}</b> {clockDate(leg.departLocal)}<span>{leg.from.name} ({leg.from.code})</span></dd>
        </div>
        <div className="wide">
          <dt>Arrives</dt>
          <dd><b>{clockTime(leg.arriveLocal)}</b> <span className={nextDay ? 'next-day' : undefined}>{clockDate(leg.arriveLocal)}</span><span>{leg.to.name} ({leg.to.code})</span></dd>
        </div>
        <div>
          <dt>Aircraft</dt>
          <dd>{leg.aircraft ? <>{leg.aircraft.names.join(' or ')}{' '}{leg.aircraft.basis === 'usual' && <em>usual</em>}</> : 'Not known'}</dd>
        </div>
        <div><dt>Flight time</dt><dd>{formatDuration(leg.durationMin)}</dd></div>
        {!leg.number && <div><dt>Flight number</dt><dd>Not known</dd></div>}
        {leg.flownBy && <div><dt>Flown by</dt><dd>{leg.flownBy} <em>probably</em></dd></div>}
      </dl>
    </li>
  );
}

export function Flights({ legs }: { legs: FlightLeg[] }) {
  return (
    <ol className="flights">
      {legs.map((leg, i) => (
        <Fragment key={`${leg.from.code}${leg.departLocal}`}>
          <Flight leg={leg} />
          {leg.layoverMin !== undefined && legs[i + 1] && (
            <li className="layover">Layover {formatDuration(leg.layoverMin)}<span>{leg.to.name} ({leg.to.code})</span></li>
          )}
        </Fragment>
      ))}
    </ol>
  );
}

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="facts">
      {facts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

/** The flights to choose from, side by side on the figures that differ. */
function FlightChoices({ options, selectedId, onFlight, prices, hourValue, busy, listed = 0, onAll }: {
  options: FlightOption[]; selectedId?: string; onFlight: (id: string) => void; prices?: FlightPriceActions; hourValue?: HourValue; busy?: boolean;
  /** How many flights the full list has. */
  listed?: number; onAll?: () => void;
}) {
  const best = TIME_WORTH_ON && hourValue && bestForTime(options, hourValue).id;
  return (
    <section className="choices" aria-label="Flights to choose from">
      {TIME_WORTH_ON && hourValue && <TimeWorth options={options} value={hourValue} />}
      <ul>
        {options.map((option) => {
          const { id, labels, segments } = option;
          const trip = wholeTrip(segments);
          const flight = segments.find((s) => s.mode === 'flight')!;
          const legs = flight.flights ?? [];
          const airlines = [...new Set(legs.map((leg) => leg.airline))].join(' and ');
          const selected = id === selectedId;
          const rights = rightsInShort(flight.rights);
          const cities = (flight.stops ?? []).flatMap((s) => (s.city ? [`${formatDuration(s.city.minutes)} for ${s.city.name}`] : []));
          return (
            <li key={id} className={selected ? 'selected' : undefined}>
              <p className="choice-labels">{id === best && <span className="best">Best for you</span>}{labels.map((label) => <span key={label}>{FLIGHT_LABEL[label]}</span>)}</p>
              <Fare offer={flight} />
              <p className="choice-facts"><b>{formatDuration(flight.durationMin)}</b><b>{stopsLabel(legs)}</b></p>
              <p className="choice-more">
                {formatTime(flight.departAt, flight.from)} to {formatTime(flight.arriveAt, flight.to)}
                {formatDate(flight.arriveAt, flight.to) !== formatDate(flight.departAt, flight.from) && `, ${formatDate(flight.arriveAt, flight.to)}`}
                <span>{[...legs.map((leg) => leg.from.code), flight.to.code].join(' – ')}</span>
                <span>{airlines}</span>
              </p>
              <p className="choice-warnings">{[...new Set([...(flight.bagsMissing ? ['Bags not included'] : []), ...(flight.stops ?? []).flatMap(stopWarnings)])].map((w) => <span key={w}>{w}</span>)}</p>
              {(rights || cities.length > 0) && <p className="choice-rights">{cities.map((c) => <span key={c} className="good">{c}</span>)}{rights && <span className={rights.pays ? 'good' : undefined}>{rights.text}</span>}</p>}
              <p className="choice-trip">Door to door <b>{formatDuration(trip.minutes)}</b> <b>{formatMoney(trip.money)}</b></p>
              {prices && <AirlineLine flight={flight} links={prices.links[flight.offerId]} checking={prices.checking} />}
              <button type="button" className="switch-mode" aria-disabled={busy || selected} aria-pressed={selected} aria-label={`${selected ? 'Selected' : 'Choose'}: ${airlines}, ${formatTime(flight.departAt, flight.from)}`} onClick={() => { if (!busy && !selected) onFlight(id); }}>
                {selected ? 'Selected' : 'Choose'}
              </button>
            </li>
          );
        })}
      </ul>
      {onAll && listed > options.length && <button type="button" className="quiet all-flights" disabled={busy} onClick={onAll}>See all {listed} flights</button>}
    </section>
  );
}

/** The other way to make this hop, with its price and a button to change over. */
function OtherOption({ option, instead, segmentId, onSwitch, busy }: {
  option: PricedOffer; instead: PricedOffer; segmentId: string; onSwitch: (segmentId: string) => void; busy?: boolean;
}) {
  const name = option.mode === 'cab' ? 'cab' : 'transit';
  // The first service of the morning can be hours after the cab.
  const waits = name === 'transit' && Date.parse(option.departAt) - Date.parse(instead.departAt) > 45 * 60_000;
  const day = formatDate(option.departAt, option.from);
  return (
    <div className={`other ${option.mode}`}>
      <ModeIcon mode={option.mode} />
      <p>
        <b>{name === 'cab' ? 'Or take a cab' : `Or ${waits ? 'wait for' : 'take'} transit`}</b>
        {name === 'transit' && <span>{option.serviceName}</span>}
        <span>{formatDuration(option.durationMin)}, {day !== formatDate(instead.departAt, instead.from) && `${day}, `}{formatTime(option.departAt, option.from)} to {formatTime(option.arriveAt, option.to)}</span>
      </p>
      <Fare offer={option} />
      <button type="button" className="switch-mode" disabled={busy} onClick={() => onSwitch(segmentId)}>Switch to {name}</button>
    </div>
  );
}

function Fare({ offer }: { offer: PricedOffer }) {
  const converted = offer.fare.currency !== offer.fareInDisplayCurrency.currency && offer.fare.amountMinor > 0;
  return (
    <p className="fare">
      {offer.mode === 'walk' ? 'Free' : formatMoney(offer.fareInDisplayCurrency)}
      {converted && <span>{formatMoney(offer.fare)}</span>}
      {offer.mode !== 'walk' && <span className={`quote ${offer.quote.kind}`}>{QUOTE_LABEL[offer.quote.kind]}</span>}
    </p>
  );
}

function SegmentRow({ segment: s, previous, first, last, extra, choices, compare, onSwitch, busy }: {
  segment: Segment; previous?: Segment; first: boolean; last: boolean; extra?: ReactNode; choices?: ReactNode; compare?: ReactNode;
  onSwitch?: (segmentId: string) => void; busy?: boolean;
}) {
  const departDay = formatDate(s.departAt, s.from);
  const arriveDay = formatDate(s.arriveAt, s.to);
  return (
    <>
      {s.before && (
        <li className="gap"><span>{formatDuration(s.before.minutes)}</span><span>{s.before.label}</span></li>
      )}
      <li className={`segment ${s.mode}${first ? ' first' : ''}${last ? ' last' : ''}`}>
        <Stop iso={s.departAt} place={s.from} showDate={first || (previous !== undefined && formatDate(previous.arriveAt, previous.to) !== departDay)} />
        <div className="ride">
          <ModeIcon mode={s.mode} />
          <div className="ride-main">
            <h3>{MODE_LABEL[s.mode]}{s.mode !== 'walk' && <span> {s.flights ? stopsLabel(s.flights) : s.serviceName}</span>}</h3>
            <p className="ride-facts">{formatDuration(s.durationMin)}, {formatKm(s.distanceKm)}{s.timing && `, ${TIMING_LABEL[s.timing.kind]}`}</p>
            {s.decision.note && <p className="ride-facts">{s.decision.note}</p>}
            {extra}
          </div>
          <Fare offer={s} />
          {choices}
          {compare}
          <div className="ride-more">
            {s.flights && <Flights legs={s.flights} />}
            {s.facts && s.facts.length > 0 && <Facts facts={s.facts} />}
            {s.link && <p className="source-link"><a href={s.link.url} target="_blank" rel="noreferrer">{s.link.label}</a></p>}
            <details>
              <summary>Why {MODE_LABEL[s.mode].toLowerCase()}, and where the price is from</summary>
              <ul>
                <li><b>Choice:</b> {s.decision.reason}</li>
                {choices && <li><b>Flights offered:</b> Picked from the flights found for that day, not from every airline.</li>}
                {s.mode !== 'walk' && <li><b>{QUOTE_LABEL[s.quote.kind]}:</b> {s.quote.note}</li>}
                {s.timing && <li><b>Times:</b> {s.timing.note}</li>}
                {s.flights?.some((f) => f.aircraft?.basis === 'usual') && <li><b>Aircraft:</b> The type that usually flew this flight in the same season of 2026. The airline can change it.</li>}
                {s.alternative && onSwitch && <li><b>{MODE_LABEL[s.alternative.mode]} price:</b> {s.alternative.quote.note}</li>}
              </ul>
            </details>
          </div>
          {s.alternative && onSwitch && <OtherOption option={s.alternative} instead={s} segmentId={s.id} onSwitch={onSwitch} busy={busy} />}
        </div>
        <Stop iso={s.arriveAt} place={s.to} showDate={arriveDay !== departDay} />
      </li>
    </>
  );
}
