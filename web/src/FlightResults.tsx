/** Every flight found for one journey: filters on the side, a list to sort, and a panel with the details of one. */
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cabinOf, CABINS, journeyName } from '../../shared/trip.ts';
import { partyOf, partyText, peopleIn } from '../../shared/party.ts';
import { airlinesOf, answersFor, answerTo, arriveLocal, carryOver, DAY_PARTS, daysLater, departLocal, filterFlights, filtersOn, lowestOf, NO_FILTER, sortFlights, SORTS, stopsOf, type Answer, type DayPart, type FlightFilter, type ListName, type Sort, type TestName } from '../../shared/flightFilter.ts';
import type { Bags, FlightDetails, Itinerary, Journey, ListedFlight } from '../../shared/types.ts';
import { getFlightDetails } from './api.ts';
import { clockDate, clockTime, formatDuration, formatMoney, QUOTE_LABEL, stopsLabel } from './format.ts';
import { afterClosing, useSlidingRows } from './motion.ts';
import { Flights } from './JourneyView.tsx';
import { rightsInShort } from './Rights.tsx';
import { stopWarnings } from './TripExtras.tsx';

/** Longer lists come a page at a time. */
const PAGE = 15;
/** Answers shown before "Show all". */
const FEW = 6;
const SLIDER_STEP_MIN = 30;

const STOPS: Record<string, string> = { 0: 'Non-stop', 1: '1 stop', 2: '2 or more stops' };
/** What an answer is called, and a line that explains it. */
type Label = [name: string, more?: string];
const clock = (hour: number, minute = '00') => clockTime(`2000-01-01T${String(hour).padStart(2, '0')}:${minute}`);
const partName = (value: string): Label => {
  const { name, from, before } = DAY_PARTS[value as DayPart];
  return [name, `${clock(from)} to ${clock(before - 1, '59')}`];
};

/** What the trip is made of so far, and where to go next. */
export interface Step {
  key: string;
  name: string;
  /** The flight picked in it. */
  detail?: string;
  current: boolean;
  /** Left out while an earlier step has to be done first. */
  onOpen?: () => void;
}
export const Stepper = ({ steps, busy }: { steps: Step[]; busy: boolean }) => (
  <nav className="stepper" aria-label="Steps">
    <ol>
      {steps.map(({ key, name, detail, current, onOpen }) => (
        <li key={key}>
          <button type="button" disabled={busy || !onOpen} aria-current={current ? 'step' : undefined} onClick={onOpen}><b>{name}</b>{detail && <span>{detail}</span>}</button>
        </li>
      ))}
    </ol>
  </nav>
);

export const flightInShort = (f: ListedFlight | undefined) =>
  f && `${clockTime(departLocal(f))} ${f.from.code} to ${clockTime(arriveLocal(f))} ${f.to.code}, ${airlinesOf(f).join(' and ')}`;

/** How the traveller left a list of flights. */
export interface ListView { filter: FlightFilter; sort: Sort; pages: number }

interface Props {
  itinerary: Itinerary;
  journey: Journey;
  /** Shown as picked, once the traveller has picked one. */
  pickedId?: string;
  busy: boolean;
  /** More flights are on their way. */
  searching: boolean;
  error: string | null;
  tracker?: ReactNode;
  onPick: (offerId: string, bags?: Bags) => void;
  /** Goes on with the flights the app recommends. */
  onSkip: () => void;
  /** Where each list keeps its filters and order while another step is open. */
  views: Map<string, ListView>;
}

export function FlightResults({ itinerary, journey, pickedId, busy, searching, error, tracker, onPick, onSkip, views }: Props) {
  const { request } = itinerary;
  const list = journey.flightList!;
  const viewKey = `${itinerary.id} ${journey.direction}`;
  const left = views.get(viewKey);
  const [filter, setFilter] = useState<FlightFilter>(() => left?.filter ?? NO_FILTER);
  const [sort, setSort] = useState<Sort>(left?.sort ?? 'recommended');
  const [pages, setPages] = useState(left?.pages ?? 1);
  useEffect(() => { views.set(viewKey, { filter, sort, pages }); }, [views, viewKey, filter, sort, pages]);
  const [open, setOpen] = useState<ListedFlight | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Another day brings another list. The filters and the order stay.
  const [listed, setListed] = useState(itinerary.id);
  if (listed !== itinerary.id) {
    setListed(itinerary.id);
    setFilter(carryOver(filter, list));
    setPages(1);
    setOpen(null);
  }
  const change = (next: Partial<FlightFilter>) => { setFilter({ ...filter, ...next }); setPages(1); };

  const found = useMemo(() => sortFlights(filterFlights(list, filter), sort), [list, filter, sort]);
  const visible = found.slice(0, pages * PAGE);
  const rows = useRef<HTMLUListElement>(null);
  useSlidingRows(rows, visible.map((f) => f.offerId).join('\n'));
  const cheapest = lowestOf(list)?.offerId;
  const fastest = useMemo(() => Math.min(...list.map((f) => f.durationMin)), [list]);
  const title = journey.direction === 'return' ? 'Choose a returning flight' : request.tripType === 'multi-city' ? `Choose a flight for ${journeyName(journey.direction, request).toLowerCase()}` : 'Choose a departing flight';
  const on = filtersOn(filter);
  const party = partyOf(request);
  const { from, to } = list[0]!;
  return (
    <div className="finder">
      <aside className="filters" aria-label="Filters">
        {tracker}
        <button type="button" className="secondary filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>{filtersOpen ? 'Hide filters' : `Filters${on ? ` (${on})` : ''}`}</button>
        <div className={filtersOpen ? 'filter-groups open' : 'filter-groups'}>
          <div className="filter-head">
            <h2>Filter by</h2>
            {on > 0 && <button type="button" className="quiet" onClick={() => change({ ...NO_FILTER, maxMin: undefined })}>Clear all</button>}
          </div>
          <Filters list={list} filter={filter} onChange={change} />
        </div>
      </aside>
      <section className="results" aria-labelledby="results-title">
        <header>
          <div>
            <h2 id="results-title">{title}</h2>
            <p className="route">{clockDate(departLocal(list[0]!))}, {from.label} to {to.label}</p>
          </div>
          <div className="field sort">
            <label htmlFor="sort-flights">Sort by</label>
            <select id="sort-flights" value={sort} onChange={(e) => { setSort(e.target.value as Sort); setPages(1); }}>
              {Object.entries(SORTS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </div>
        </header>
        <p className="results-note">
          <span role="status">{found.length === list.length ? `${list.length} flights` : `${found.length} of ${list.length} flights`}{searching && ', looking for more…'}</span>
          {CABINS[cabinOf(request)]}, for {partyText(party)}, this flight only.
          <button type="button" className="quiet" disabled={busy} onClick={onSkip}>Skip, use the best picks</button>
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {found.length === 0 && (
          <div className="no-flights"><p>No flight fits all of these filters.</p><button type="button" className="secondary" onClick={() => change({ ...NO_FILTER, maxMin: undefined })}>Clear all filters</button></div>
        )}
        <ul ref={rows}>
          {visible.map((f) => (
            <FlightRow key={f.offerId} flight={f} forAll={peopleIn(party) > 1} onOpen={() => setOpen(f)}
              badges={[...(f.offerId === pickedId ? ['Your pick'] : []), ...(f === list[0] ? ['Recommended'] : []), ...(f.offerId === cheapest ? ['Cheapest'] : []), ...(f.durationMin === fastest ? ['Fastest'] : [])]} />
          ))}
        </ul>
        {found.length > pages * PAGE && <button type="button" className="secondary more-flights" onClick={() => setPages(pages + 1)}>Show {Math.min(PAGE, found.length - pages * PAGE)} more</button>}
      </section>
      {open && <FlightPanel key={open.offerId} itinerary={itinerary} journey={journey} flight={open} busy={busy} error={error} onPick={(bags) => onPick(open.offerId, bags)} onClose={() => setOpen(null)} />}
    </div>
  );
}

function FlightRow({ flight: f, badges, forAll, onOpen }: { flight: ListedFlight; badges: string[]; forAll: boolean; onOpen: () => void }) {
  const airlines = airlinesOf(f);
  const later = daysLater(f);
  const changes = (f.flights ?? []).slice(0, -1).map((leg) => `${leg.layoverMin === undefined ? '' : `${formatDuration(leg.layoverMin)} in `}${leg.to.code}`);
  const tight = !f.oneTicket && stopsOf(f) > 0 && airlines.length > 1;
  return (
    <li data-row={f.offerId}>
      <button type="button" className="flight-row" aria-haspopup="dialog" onClick={onOpen}>
        {/* A code in place of a logo, which belongs to the airline. */}
        <span className="airline-code" aria-hidden="true">{f.flights?.[0]?.number?.split(' ')[0] ?? airlines[0]?.slice(0, 2) ?? '✈'}</span>
        <span className="row-times">
          {badges.length > 0 && <span className="row-badges">{badges.map((b) => <em key={b} className={b === 'Cheapest' ? 'good' : undefined}>{b}</em>)}</span>}
          <b>{clockTime(departLocal(f))} – {clockTime(arriveLocal(f))}{later !== 0 && <sup title={`Arrives ${clockDate(arriveLocal(f))}`}>{later > 0 ? '+' : ''}{later}<span className="sr-only"> {Math.abs(later) === 1 ? 'day' : 'days'}</span></sup>}</b>
          <span>{f.from.code} – {f.to.code}</span>
          <span>{airlines.join(', ')}</span>
        </span>
        <span className="row-length">
          <b>{formatDuration(f.durationMin)}, {stopsLabel(f.flights ?? [])}</b>
          {changes.length > 0 && <span>{changes.join(', ')}</span>}
          {tight && <span>May be separate tickets</span>}
        </span>
        <span className="row-price">
          <b>{formatMoney(f.fareInDisplayCurrency)}</b>
          {forAll && <span>for everyone</span>}
          <span className={`quote ${f.quote.kind}`}>{QUOTE_LABEL[f.quote.kind]}</span>
        </span>
      </button>
    </li>
  );
}

function Filters({ list, filter, onChange }: { list: ListedFlight[]; filter: FlightFilter; onChange: (next: Partial<FlightFilter>) => void }) {
  const id = useId();
  const times = list.map((f) => f.durationMin);
  const round = (n: number, way: (n: number) => number) => way(n / SLIDER_STEP_MIN) * SLIDER_STEP_MIN;
  const [least, most] = [round(Math.min(...times), Math.ceil), round(Math.max(...times), Math.ceil)];
  const group = (name: ListName, title: string, label: (value: string) => Label, always = false) => (
    <Group title={title} answers={answersFor(list, filter, name)} ticked={filter[name]} label={label} always={always}
      onTick={(value, on) => onChange({ [name]: on ? [...filter[name], value] : filter[name].filter((v) => v !== value) })} />
  );
  const tests = (title: string, names: [TestName, string][]) => {
    const answers = names.flatMap(([name]) => answerTo(list, filter, name) ?? []);
    return answers.length > 0 && (
      <Group title={title} always answers={answers} ticked={names.flatMap(([name]) => (filter[name] ? [name] : []))}
        label={(value) => [names.find(([name]) => name === value)![1]]} onTick={(value, on) => onChange({ [value]: on })} />
    );
  };
  const airports = new Map(list.flatMap((f) => [f.from, f.to]).map((p) => [p.code ?? p.label, p.label]));
  const stops = new Map(list.flatMap((f) => (f.flights ?? []).slice(1).map((leg) => [leg.from.code, leg.from.name])));
  const airport = (names: Map<string, string>) => (code: string): Label => [code, names.get(code)];
  return (
    <>
      {group('stops', 'Stops', (v) => [STOPS[v]!])}
      {group('airlines', 'Airlines', (v) => [v])}
      {tests('Bags in the price', [['cabinBag', 'Cabin bag'], ['checkedBag', 'Checked bag']])}
      {tests('Ticket and price', [['oneTicket', 'All on one ticket'], ['live', 'Live prices only']])}
      {least < most && (
        <div className="filter-group">
          <h3><label htmlFor={`${id}-time`}>Total travel time</label></h3>
          <input id={`${id}-time`} type="range" min={least} max={most} step={SLIDER_STEP_MIN} value={Math.min(most, filter.maxMin ?? most)} aria-valuetext={`Up to ${formatDuration(filter.maxMin ?? most)}`}
            onChange={(e) => onChange({ maxMin: Number(e.target.value) >= most ? undefined : Number(e.target.value) })} />
          <p>Up to {formatDuration(filter.maxMin ?? most)}</p>
        </div>
      )}
      {group('departs', 'Departure time', partName)}
      {group('arrives', 'Arrival time', partName)}
      {group('from', 'Departure airport', airport(airports))}
      {group('to', 'Arrival airport', airport(airports))}
      {group('via', 'Layover airport', airport(stops), true)}
    </>
  );
}

/** One question with its answers. Left out when there is only one answer, unless `always` is set. */
function Group({ title, answers, ticked, label, always, onTick }: {
  title: string; answers: Answer[]; ticked: string[]; label: (value: string) => Label; always?: boolean; onTick: (value: string, on: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  if (!answers.length || (answers.length < 2 && !always)) return null;
  const shown = all ? answers : answers.filter((a, i) => i < FEW || ticked.includes(a.value));
  return (
    <fieldset className="filter-group">
      <legend>{title}<span>From</span></legend>
      {shown.map(({ value, count, from }) => (
        <label key={value} className={count ? undefined : 'none'}>
          <input type="checkbox" checked={ticked.includes(value)} onChange={(e) => onTick(value, e.target.checked)} />
          <span>{label(value)[0]} <i>({count})</i>{label(value)[1] && <small>{label(value)[1]}</small>}</span>
          <span>{from && formatMoney(from)}</span>
        </label>
      ))}
      {answers.length > shown.length && <button type="button" className="quiet" onClick={() => setAll(true)}>Show all {answers.length}</button>}
    </fieldset>
  );
}

const fareName = ({ cabin, checked }: Bags) =>
  (checked ? `${cabin ? 'Cabin and ' : ''}${checked} checked ${checked > 1 ? 'bags' : 'bag'}` : cabin ? 'Cabin bag' : 'Small bag only');

/** Slides in from the side with the whole flight and what it costs with more bags. */
function FlightPanel({ itinerary, journey, flight, busy, error, onPick, onClose }: {
  itinerary: Itinerary; journey: Journey; flight: ListedFlight; busy: boolean; error: string | null; onPick: (bags?: Bags) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [details, setDetails] = useState<FlightDetails | null>(null);
  const [problem, setProblem] = useState('');
  /** The fare that was pressed, so that only its button says it is working. */
  const [pressed, setPressed] = useState<number>();
  const [tries, setTries] = useState(0);
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  useEffect(() => {
    let stopped = false;
    setProblem('');
    getFlightDetails(itinerary.id, journey.direction, flight.offerId).then((d) => { if (!stopped) setDetails(d); }, (e: Error) => { if (!stopped) setProblem(e.message); });
    return () => { stopped = true; };
  }, [itinerary.id, journey.direction, flight.offerId, tries]);

  const full = details?.flight;
  const warnings = [...new Set((full?.stops ?? []).flatMap(stopWarnings))];
  const rights = rightsInShort(full?.rights);
  const fares = details?.fares ?? [{ asked: flight.bags ?? { cabin: 0, checked: 0 }, bags: flight.bags, price: flight.fareInDisplayCurrency, quote: flight.quote }];
  const many = peopleIn(partyOf(itinerary.request)) > 1;
  return (
    <dialog ref={dialog} className="flight-panel" aria-labelledby="panel-title" onClose={() => void afterClosing(dialog.current!).then(onClose)} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="panel-body">
        <header>
          <div>
            <h2 id="panel-title">Select fare to {flight.to.label}</h2>
            <p className="route">{flightInShort(flight)}</p>
          </div>
          <button type="button" className="secondary" onClick={() => dialog.current!.close()}>Close</button>
        </header>
        <p className="panel-facts"><b>{formatDuration(flight.durationMin)}</b><b>{stopsLabel(flight.flights ?? [])}</b><b>{CABINS[cabinOf(itinerary.request)]}</b></p>
        {warnings.length > 0 && <p className="choice-warnings">{warnings.map((w) => <span key={w}>{w}</span>)}</p>}
        {rights && <p className={rights.pays ? 'good' : undefined}>{rights.text}</p>}
        <details className="panel-flights" open={stopsOf(flight) === 0}><summary>Flight details</summary><Flights legs={flight.flights ?? []} /></details>
        <h3>Fares{many && `, for ${partyText(partyOf(itinerary.request))}`}</h3>
        <ul className="fares" aria-busy={!details && !problem}>
          {fares.map((fare, i) => (
            <li key={`${fare.asked.cabin}-${fare.asked.checked}`}>
              <p className="fare-price"><b>{formatMoney(fare.price)}</b><span className={`quote ${fare.quote.kind}`}>{QUOTE_LABEL[fare.quote.kind]}</span></p>
              <h4>{fare.bags ? fareName(fare.bags) : 'Standard fare'}</h4>
              <ul>
                {fare.bags ? (
                  <>
                    <Included yes>Small bag under the seat</Included>
                    <Included yes={fare.bags.cabin > 0}>Cabin bag</Included>
                    <Included yes={fare.bags.checked > 0}>{fare.bags.checked > 1 ? `${fare.bags.checked} checked bags` : 'Checked bag'}</Included>
                  </>
                ) : <Included>Bags: check with the airline</Included>}
              </ul>
              {/* The price in the list was found with the bags of the trip, so it needs no other ones. */}
              <button type="button" className="primary" disabled={busy || (!details && !problem)} aria-label={`Select ${fare.bags ? fareName(fare.bags) : 'standard fare'}, ${formatMoney(fare.price)}`} onClick={() => { setPressed(i); onPick(i === 0 ? undefined : fare.asked); }}>{busy && pressed === i ? 'One moment…' : 'Select'}</button>
            </li>
          ))}
          {!details && !problem && <li className="fare-waiting" aria-hidden="true"><i /><i /><i /></li>}
        </ul>
        <p className="small" role="status">
          {problem ? <>{problem} <button type="button" className="quiet" onClick={() => setTries(tries + 1)}>Try again</button></>
            : !details ? 'Looking up prices with more bags…'
              : <Fragment>{details.incomplete && 'Some prices with more bags did not load. '}Seat choice, changes and refunds are up to the airline.</Fragment>}
        </p>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </dialog>
  );
}

/** `yes` left out means that it is not known. */
const Included = ({ yes, children }: { yes?: boolean; children: ReactNode }) => (
  <li className={yes === undefined ? undefined : yes ? 'yes' : 'no'}>{yes === false && <span className="sr-only">Not included: </span>}{children}</li>
);
