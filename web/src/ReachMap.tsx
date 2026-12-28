/** Everywhere that a budget and a time allow, from the traveller's own door. */
import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AppConfig, GeocodeResult, Money, Reach, Reached, TripRequest } from '../../shared/types.ts';
import { AddressField, type AddressFieldHandle } from './AddressField.tsx';
import { ApiError, findReach } from './api.ts';
import { formatDate, formatDuration, formatTime } from './format.ts';
import { fitMap, greatCircle, landInView, useLand, type Spot } from './mapMath.ts';

const MOST_LISTED = 12;
const SORTS = {
  far: { name: 'Farthest', by: (km: (p: Reached) => number) => (a: Reached, b: Reached) => km(b) - km(a) },
  cheap: { name: 'Cheapest', by: () => (a: Reached, b: Reached) => a.cost.amountMinor - b.cost.amountMinor },
  soon: { name: 'Soonest', by: () => (a: Reached, b: Reached) => a.minutes - b.minutes },
} as const;
type Sort = keyof typeof SORTS;

const twoDigits = (n: number) => String(n).padStart(2, '0');
const dayOf = (date: Date) => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
const daysOn = (n: number) => { const date = new Date(); date.setDate(date.getDate() + n); return dayOf(date); };
/** Nobody sets off in the small hours unless they say so. */
const nextHour = () => `${twoDigits(Math.min(23, Math.max(7, new Date().getHours() + 1)))}:00`;

const kmTo = (from: Reach['from'], { hub }: Reached) => {
  const line = greatCircle([from.lon, from.lat], [hub.lon, hub.lat]);
  return line.slice(1).reduce((sum, [lon, lat], i) => sum + Math.hypot((lon - line[i]![0]) * Math.cos((lat * Math.PI) / 180), lat - line[i]![1]) * 111.2, 0);
};
/** An estimate has no cents. */
const whole = ({ amountMinor, currency }: Money) => {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 });
  return format.format(amountMinor / 10 ** new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!);
};
const keyOf = (p: Reached) => `${p.city},${p.hub.countryCode}`;

function PlacesMap({ reach, places, chosen, onChoose }: { reach: Reach; places: Reached[]; chosen?: Reached; onChoose: (place: Reached) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const land = useLand();
  useLayoutEffect(() => {
    const el = svg.current!;
    const measure = () => setSize([el.clientWidth, el.clientHeight]);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  const drawn = useMemo(() => {
    const [width, height] = size;
    if (!width || !height) return undefined;
    const door: Spot = [reach.from.lon, reach.from.lat];
    // The way over the globe tells on which side of the map a place across the Pacific goes.
    const lines = new Map(places.map((p) => [keyOf(p), greatCircle(door, [p.hub.lon, p.hub.lat])]));
    const map = fitMap([door, ...[...lines.values()].map((l) => l.at(-1)!)], width, height, { top: 26, right: 26, bottom: 26, left: 26 }, 12);
    const path = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
    return { coast: landInView(land, map).map((ring) => `${path(ring)}z`).join(''), door: map.xy(door), line: (p: Reached) => path(lines.get(keyOf(p))!.map(map.xy)), at: (p: Reached) => map.xy(lines.get(keyOf(p))!.at(-1)!) };
  }, [size, land, places, reach]);
  const label = chosen && drawn ? drawn.at(chosen) : undefined;
  return (
    <svg ref={svg} className="reach-map" role="group" aria-label={`Map of ${places.length} places`}>
      {drawn && (
        <>
          <path className="land" d={drawn.coast} />
          {chosen && <path className="hop" d={drawn.line(chosen)} />}
          {places.map((p) => {
            const [x, y] = drawn.at(p);
            return <circle key={keyOf(p)} className={`${p.minutes < 6 * 60 ? 'low' : p.minutes < 12 * 60 ? 'middle' : 'high'}${p === chosen ? ' chosen' : ''}`} cx={x} cy={y} r={p === chosen ? 7 : 4.5} onClick={() => onChoose(p)}><title>{`${p.city}, ${whole(p.cost)}, ${formatDuration(p.minutes)}`}</title></circle>;
          })}
          <circle className="door" cx={drawn.door[0]} cy={drawn.door[1]} r="6" />
          {label && chosen && <text x={Math.min(Math.max(label[0], 60), size[0] - 60)} y={label[1] < 40 ? label[1] + 24 : label[1] - 13} textAnchor="middle">{chosen.city}</text>}
        </>
      )}
    </svg>
  );
}

interface Props {
  config: AppConfig;
  busy: boolean;
  onPlan: (request: TripRequest) => void;
  onClose: () => void;
}

export function ReachMap({ config, busy, onPlan, onClose }: Props) {
  const id = useId();
  const field = useRef<AddressFieldHandle>(null);
  const [origin, setOrigin] = useState<GeocodeResult | null>(null);
  const [budget, setBudget] = useState('300');
  const [currency, setCurrency] = useState('USD');
  const [leave, setLeave] = useState(() => ({ date: daysOn(0), time: nextHour() }));
  const [by, setBy] = useState(() => ({ date: daysOn(1), time: '19:00' }));
  const [asked, setAsked] = useState<{ reach: Reach; origin: TripRequest['origin']; leave: typeof leave; currency: string }>();
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string }>();
  const [sort, setSort] = useState<Sort>('far');
  const [chosen, setChosen] = useState<Reached>();
  const [all, setAll] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    if (!origin) return setError({ field: 'origin', message: field.current!.offer() ? 'Pick the right match.' : 'Enter a start address.' });
    const amount = Number(budget.replace(/[,\s]/g, ''));
    if (!(amount > 0)) return setError({ message: 'Enter a budget above zero.' });
    if (`${by.date}T${by.time}` <= `${leave.date}T${leave.time}`) return setError({ message: 'The time to be there is before the time you leave.' });
    setLooking(true);
    try {
      const { label, lat, lon, countryCode, city } = origin;
      const from = { label, lat, lon, countryCode, city };
      const reach = await findReach({ origin: from, budget: amount, currency, departDate: leave.date, departTime: leave.time, arriveDate: by.date, arriveTime: by.time });
      setAsked({ reach, origin: from, leave, currency });
      setChosen(undefined);
      setAll(false);
    } catch (e) {
      setError(e instanceof ApiError ? { field: e.field, message: e.message } : { message: 'Something went wrong. Try again.' });
    } finally {
      setLooking(false);
    }
  };

  const reach = asked?.reach;
  const places = useMemo(() => {
    if (!reach) return [];
    const far = new Map(reach.places.map((p) => [p, kmTo(reach.from, p)]));
    return [...reach.places].sort(SORTS[sort].by((p) => far.get(p)!));
  }, [reach, sort]);
  const listed = all ? places : places.slice(0, MOST_LISTED);
  const plan = ({ hub }: Reached) => onPlan({
    origin: asked!.origin, destination: { label: hub.label, lat: hub.lat, lon: hub.lon, countryCode: hub.countryCode },
    tripType: 'one-way', departDate: asked!.leave.date, earliestTime: asked!.leave.time, currency: asked!.currency,
  });
  const moment = (name: string, value: typeof by, set: (v: typeof by) => void) => (
    <div className="field when">
      <label htmlFor={`${id}-${name}`}>{name}</label>
      <div className="when-input">
        <input id={`${id}-${name}`} type="date" min={daysOn(0)} value={value.date} onChange={(e) => set({ ...value, date: e.target.value })} />
        <input type="time" aria-label={`${name}, time`} value={value.time} onChange={(e) => set({ ...value, time: e.target.value })} />
      </div>
    </div>
  );
  return (
    <section className="reach" aria-label="How far can I get?">
      <form className="trip-form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="reach-title"><h2>How far can I get?</h2><button type="button" className="quiet" onClick={onClose}>Plan a trip instead</button></div>
        <AddressField label="From" value={origin} ref={field} onChange={(v) => { setOrigin(v); setError(undefined); }} error={error?.field === 'origin' ? error.message : undefined} />
        <div className="options">
          <div className="field reach-budget">
            <label htmlFor={`${id}-budget`}>Budget, one adult, one way</label>
            <div className="when-input">
              <input id={`${id}-budget`} inputMode="decimal" autoComplete="off" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^\d.,\s]/g, ''))} />
              <select aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>{config.currencies.map((c) => <option key={c}>{c}</option>)}</select>
            </div>
          </div>
          {moment('Leave after', leave, setLeave)}
          {moment('Be there by', by, setBy)}
          <button className="primary" disabled={looking}>{looking ? 'Looking…' : 'Show places'}</button>
        </div>
        {error && error.field !== 'origin' && <p className="error" role="alert">{error.message}</p>}
      </form>
      {reach && (
        <div className="reach-results">
          <p role="status"><b>{places.length === 0 ? 'Nowhere fits that budget and time.' : `${places.length} ${places.length === 1 ? 'place' : 'places'} in reach.`}</b>{places.length === 0 && ' Try a later time or more money.'}</p>
          {places.length > 0 && (
            <>
              <PlacesMap reach={reach} places={reach.places} chosen={chosen} onChoose={setChosen} />
              <p className="reach-key"><span className="low" />Under 6 h <span className="middle" />6 to 12 h <span className="high" />Over 12 h</p>
              {chosen && (
                <div className="reach-chosen">
                  <p><b>{chosen.city}, {chosen.country}</b><span>There {formatTime(chosen.arriveAt, chosen)}, {formatDate(chosen.arriveAt, chosen)}. {formatDuration(chosen.minutes)} by {chosen.mode === 'train' ? 'train' : 'plane'}{chosen.via && `, via ${chosen.via}`}</span></p>
                  <p className="fare">{whole(chosen.cost)}<span className="quote">Estimate</span></p>
                  <button type="button" className="primary" disabled={busy} onClick={() => plan(chosen)}>{busy ? 'Planning…' : 'Plan it with real prices'}</button>
                </div>
              )}
              <div className="reach-sort" role="group" aria-label="Order">
                {(Object.keys(SORTS) as Sort[]).map((key) => <button key={key} type="button" className="quiet" aria-pressed={sort === key} onClick={() => setSort(key)}>{SORTS[key].name}</button>)}
              </div>
              <ul>
                {listed.map((p) => (
                  <li key={keyOf(p)}>
                    <button type="button" aria-pressed={p === chosen} onClick={() => setChosen(p)}>
                      <span><b>{p.city}</b> {p.country}</span><span>{formatDuration(p.minutes)}</span><b>{whole(p.cost)}</b>
                    </button>
                  </li>
                ))}
              </ul>
              {places.length > MOST_LISTED && <button type="button" className="quiet" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${places.length}`}</button>}
            </>
          )}
          <p className="small">Estimated fares and usual flight times, with the ride from your door. The real price can be a third higher or lower. At most one change of plane.</p>
        </div>
      )}
    </section>
  );
}
