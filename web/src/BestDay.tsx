import { useEffect, useRef, useState } from 'react';
import type { DayCheck, DayChoice, Itinerary, Money, TripRequest } from '../../shared/types.ts';
import { wholeTrip } from '../../shared/cost.ts';
import { ApiError, checkDay } from './api.ts';
import { clockDate, formatDuration, formatMoney } from './format.ts';
import { shiftDate } from './WeekStrip.tsx';
import { costWithTime, TIME_WORTH_ON, type HourValue } from './TripExtras.tsx';

const DAYS_EACH_WAY = 3;
/** The free flight source is asked gently. */
const AT_ONCE = 2;

type Day = { request: TripRequest; check?: DayCheck; error?: string };

/** The plan on screen, as the same figures the other days come back with. Fees typed in for its flight are left out, because no other day has them. */
const ownCheck = ({ request, journeys }: Itinerary): DayCheck => ({
  departDate: request.departDate, ...(request.returnDate ? { returnDate: request.returnDate } : {}),
  journeys: journeys.map((j) => (j.flightOptions ?? [j]).map(({ segments }) => {
    const { minutes, money } = wholeTrip(segments.map(({ fees, ...s }) => ({ ...s, fees: fees?.filter((f) => f.kind !== 'entered') })));
    return { minutes, cost: money, live: segments.every((s) => s.mode !== 'flight' || s.quote.kind !== 'estimate') };
  })),
});

/** The best flight each way for the traveller's time, added up. */
function bestOf(check: DayCheck, value: HourValue): { minutes: number; cost: Money; live: boolean; weighed: number } {
  const picks = check.journeys.map((choices) => {
    const live = choices.filter((c) => c.live);
    const weigh = (c: DayChoice) => costWithTime(c.minutes, c.cost, value);
    return (live.length ? live : choices).reduce((a, b) => (weigh(b) < weigh(a) ? b : a));
  });
  const minutes = picks.reduce((n, p) => n + p.minutes, 0);
  const cost = { currency: picks[0]!.cost.currency, amountMinor: picks.reduce((n, p) => n + p.cost.amountMinor, 0) };
  return { minutes, cost, live: picks.every((p) => p.live), weighed: costWithTime(minutes, cost, value) };
}

/** Compares the whole trip, door to door, on the days around the one chosen. It starts by itself. */
export function BestDay({ itinerary, value, busy, onChoose }: { itinerary: Itinerary; value: HourValue; busy: boolean; onChoose: (request: TripRequest) => void }) {
  const [days, setDays] = useState<Day[] | null>(null);
  const [working, setWorking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const compare = async () => {
    const { request } = itinerary;
    // Always seven days: close to today, the days that have passed are replaced by later ones.
    const today = new Date().toLocaleDateString('en-CA');
    const passed = Math.max(0, Math.round((Date.parse(today) - Date.parse(shiftDate(request.departDate, -DAYS_EACH_WAY))) / 86_400_000));
    const all = Array.from({ length: 2 * DAYS_EACH_WAY + 1 }, (_, i): Day => {
      const move = i - DAYS_EACH_WAY + Math.min(passed, DAYS_EACH_WAY);
      return { request: { ...request, departDate: shiftDate(request.departDate, move), ...(request.returnDate ? { returnDate: shiftDate(request.returnDate, move) } : {}), ...(request.more ? { more: request.more.map((leg) => ({ ...leg, departDate: shiftDate(leg.departDate, move) })) } : {}) } };
    });
    const queue = all.filter((d) => d.request.departDate !== request.departDate);
    setDays(all);
    setWorking(true);
    const next = async (): Promise<void> => {
      const day = queue.shift();
      if (!day || !mounted.current) return;
      const result = await checkDay(day.request).then((check) => ({ check }), (e: unknown) => ({ error: e instanceof ApiError && e.code !== 'UNKNOWN' ? 'No trip found' : 'Could not check' }));
      if (!mounted.current) return;
      setDays((now) => now!.map((d) => (d.request.departDate === day.request.departDate ? { ...d, ...result } : d)));
      return next();
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    if (mounted.current) setWorking(false);
  };

  // Opening it starts the comparison, once.
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) void compare();
    started.current = true;
  }, []);
  if (!days) return null;
  const rows = days.map((d) => {
    const own = d.request.departDate === itinerary.request.departDate;
    const check = own ? ownCheck(itinerary) : d.check;
    return { ...d, own, best: check && bestOf(check, value) };
  });
  // An estimate must not beat a price that is on sale.
  const live = rows.filter((r) => r.best?.live);
  const winner = (live.length ? live : rows.filter((r) => r.best)).reduce<(typeof rows)[number] | undefined>((a, b) => (!a || b.best!.weighed < a.best!.weighed ? b : a), undefined);
  const most = Math.max(...rows.map((r) => r.best?.cost.amountMinor ?? 0));
  return (
    <section className="best-day" aria-label="Best day to go">
      <h2>Best day to go</h2>
      <p role="status">{working ? 'Checking each day. This can take up to a minute.' : winner?.own ? 'The day you picked is the best of these.' : winner ? `${clockDate(`${winner.request.departDate}T12:00`)} is the best of these.` : 'No other day could be checked.'}</p>
      <ul>
        {rows.map((r) => (
          <li key={r.request.departDate} className={!working && r === winner ? 'winner' : undefined}>
            <p className="day"><b>{clockDate(`${r.request.departDate}T12:00`)}</b>{r.request.returnDate && <span>to {clockDate(`${r.request.returnDate}T12:00`)}</span>}</p>
            {r.best ? (
              <>
                <div className="day-bar"><span style={{ width: `${(100 * r.best.cost.amountMinor) / most}%` }} /></div>
                <p className="day-cost"><b>{formatMoney(r.best.cost)}</b><span>{formatDuration(r.best.minutes)}{!r.best.live && ', estimate'}</span></p>
              </>
            ) : <p className="day-wait">{r.error ?? 'Checking…'}</p>}
            {r.own ? <p className="day-own">On screen</p>
              : <button type="button" className="quiet" disabled={busy || !r.best} aria-label={`Plan ${clockDate(`${r.request.departDate}T12:00`)}`} onClick={() => onChoose(r.request)}>Plan this day</button>}
          </li>
        ))}
      </ul>
      <p className="small">Each day shows its best flight, {TIME_WORTH_ON ? 'for the value you put on your time' : 'weighing its price against its time'}. Cost and time are door to door, without fees you typed in.</p>
    </section>
  );
}
