import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { partyOf, partyText, peopleIn } from '../../shared/party.ts';
import type { Itinerary, TripRequest, WeekDay, WeekPrices } from '../../shared/types.ts';
import { getWeek } from './api.ts';
import { clockDate, formatMoney } from './format.ts';

const DAYS = 7;
export const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const label = (date: string) => clockDate(`${date}T12:00`);

/** Weeks that loaded in full, so that going back a step does not ask for them again. */
const loaded = new Map<string, WeekPrices>();

/** The lowest flight price on seven days. It loads by itself after a plan, and any day can be planned with one press. */
export function WeekStrip({ itinerary, chosen, start, busy, onChoose }: {
  itinerary: Itinerary;
  /** The day whose results are on screen, or on their way. */
  chosen: string;
  start?: string; busy: boolean;
  /** Also says which seven days are on screen, so that they stay there. */
  onChoose: (request: TripRequest, start: string) => void;
}) {
  const { id, request } = itinerary;
  const [week, setWeek] = useState<WeekPrices | null>(() => loaded.get(`${id} ${start ?? ''}`) ?? null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>(week ? 'ready' : 'loading');
  /** Only the last request may change the screen. */
  const latest = useRef(0);
  const load = useCallback(async (from?: string) => {
    const mine = ++latest.current;
    setState('loading');
    const found = await getWeek(id, from).catch(() => null);
    if (mine !== latest.current) return;
    if (found) setWeek(found);
    if (found?.days.every((d) => d.price !== undefined)) loaded.set(`${id} ${from ?? ''}`, found);
    setState(found && found.days.some((d) => d.price !== undefined) ? 'ready' : 'failed');
  }, [id]);
  useEffect(() => {
    // Picking a day plans the same trip again, so the prices on screen still hold.
    if (state !== 'ready' || !week!.days.some((d) => d.departDate === request.departDate && d.returnDate === request.returnDate)) {
      setWeek(null);
      void load(start);
    }
    return () => { latest.current++; };
    // The start matters only when the strip loads by itself. After that the arrows move it.
  }, [load]);

  const loading = state === 'loading';
  // On a phone the days are in a row that scrolls sideways, with the chosen one in the middle.
  const row = useRef<HTMLOListElement>(null);
  const firstShown = week?.days[0]?.departDate;
  useLayoutEffect(() => {
    const own = row.current?.querySelector<HTMLElement>('.own');
    if (own) row.current!.scrollLeft = own.offsetLeft - (row.current!.clientWidth - own.offsetWidth) / 2;
  }, [chosen, firstShown]);
  const days: WeekDay[] = week?.days ?? Array.from({ length: DAYS }, (_, i) => ({ departDate: shiftDate(start ?? request.departDate, start ? i : i - 3) }));
  const first = days[0]!.departDate;
  const prices = week?.days.flatMap((d) => (d.price ? [d.price.amountMinor] : [])) ?? [];
  const lowest = prices.length > 1 ? Math.min(...prices) : undefined;
  const party = partyOf(request);
  const round = request.tripType === 'round-trip';
  const today = new Date().toLocaleDateString('en-CA');
  return (
    <section className="week" aria-label="Lowest flight prices, 7 days" aria-busy={loading}>
      <div className="week-head">
        <h2>Lowest flight prices, 7 days</h2>
        <button type="button" className="quiet" disabled={loading || first <= today} onClick={() => void load(shiftDate(first, -DAYS))}>Earlier</button>
        <button type="button" className="quiet" disabled={loading} onClick={() => void load(shiftDate(first, DAYS))}>Later</button>
      </div>
      <ol ref={row} className={loading ? 'waiting' : undefined}>
        {days.map((d) => {
          const own = d.departDate === chosen;
          const { price, returnDate } = d;
          const best = !loading && price != null && price.amountMinor === lowest;
          const shown = loading ? '…' : price ? formatMoney(price) : price === null ? 'No flight' : 'Not checked';
          return (
            <li key={d.departDate} className={[own && 'own', best && 'best'].filter(Boolean).join(' ') || undefined}>
              <button
                type="button" disabled={own || busy || loading || price === null} aria-current={own ? 'date' : undefined}
                aria-label={`${label(d.departDate)}${returnDate ? ` to ${label(returnDate)}` : ''}: ${shown}${best ? ', lowest' : ''}${own ? ', your day' : ', plan this day'}`}
                onClick={() => onChoose({ ...request, departDate: d.departDate, ...(returnDate ? { returnDate } : {}) }, first)}
              >
                <span className="week-day">{label(d.departDate)}{returnDate && <small>to {label(returnDate)}</small>}</span>
                <b className={loading ? 'price-waiting' : undefined}>{shown}</b>
                <small>{own ? 'Your day' : best ? 'Lowest' : ''}</small>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="small" role="status">
        {loading ? 'Checking 7 days…'
          : state === 'failed' ? <>The prices did not load. <button type="button" className="quiet" onClick={() => void load(week ? first : start)}>Try again</button></>
            : <><span className="quote live">Live price</span> from {week!.source}{peopleIn(party) > 1 && `, for ${partyText(party)}`}. {round ? 'Both ways, one ticket each way' : 'One ticket'}, flights only. Pick a day to plan it.</>}
      </p>
    </section>
  );
}
