/** What a plan does not usually say about a flight: which window, what the landing is like, and when to sleep. */
import { useState } from 'react';
import { flownLegs } from '../../shared/flightPath.ts';
import { JET_LAG_SOURCE, jetLag, USUAL_SLEEP, type JetLagPlan, type SleepHabit } from '../../shared/jetLag.ts';
import { landing, lightAt, type Landing, type Light } from '../../shared/landing.ts';
import { seatSide, type SeatAdvice, type Sight } from '../../shared/seatSide.ts';
import { DAY, MINUTE } from '../../shared/sky.ts';
import type { FlightLeg, Itinerary, Journey, Place } from '../../shared/types.ts';
import { formatDate, formatDuration, formatTime, MODE_LABEL, placeName } from './format.ts';
import { useAirports } from './mapMath.ts';

const iso = (time: number) => new Date(time).toISOString();
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);
/** Whole quarters of an hour read better where the figure is only a guide. */
const about = (minutes: number) => formatDuration(Math.max(15, Math.round(minutes / 15) * 15));
const clockOf = (minutes: number) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }).format(minutes * MINUTE);

/* --- Which side to sit on --- */

const seenAt = (s: Sight) => `${capital(s.name)}, ${about(s.afterMin)} after take-off`;

function seatInShort(seats: { advice: SeatAdvice }[]): string {
  const sides = seats.map(({ advice }) => advice.side);
  if (sides.length === 1) {
    const { side, sights } = seats[0]!.advice;
    return side ? `${capital(side)}: ${sights.filter((s) => s.side === side).map((s) => s.name).slice(0, 2).join(', ')}` : 'Either side';
  }
  if (!sides.some(Boolean)) return 'Either side';
  return capital(sides.map((side) => side ?? 'either').join(', then '));
}

function SeatSides({ seats }: { seats: { leg: FlightLeg; advice: SeatAdvice }[] }) {
  return (
    <>
      <ul className="guide-list">
        {seats.map(({ leg, advice: { side, sights, sunMin, shade } }) => {
          const [here, there] = [sights.filter((s) => s.side === side), sights.filter((s) => s.side !== side)];
          return (
            <li key={leg.from.code + leg.to.code}>
              <p><b>{leg.from.code} to {leg.to.code}: {side ? `sit on the ${side}` : 'either side'}</b>{side && <span>Window seat {side === 'left' ? 'A' : 'F or K'}, on most planes</span>}</p>
              {side && here.map((s) => <p key={s.name + s.afterMin}>{seenAt(s)}</p>)}
              {there.length > 0 && <p className="small">{side ? `On the ${side === 'left' ? 'right' : 'left'}` : 'To see'}: {there.map((s) => (side ? s.name : `${s.name} (${s.side})`)).join(', ')}</p>}
              <p className="small">
                {sunMin.left + sunMin.right < 15 ? 'No sun in the windows' : `Sun on the left ${formatDuration(sunMin.left)}, on the right ${formatDuration(sunMin.right)}`}
                {shade && `. For shade, sit on the ${shade}`}
              </p>
            </li>
          );
        })}
      </ul>
      <p className="small">For the shortest route on a clear day. The plane can fly another way. Left and right are as you face the front.</p>
    </>
  );
}

/* --- What landing will feel like --- */

const LIGHT: Record<Light, string> = { day: 'Daylight', dusk: 'Twilight', night: 'Dark' };
const BODY: Record<Landing['body'], string> = { asleep: 'usually asleep', waking: 'just waking up', awake: 'wide awake', 'winding down': 'ready for bed' };

function LandingFacts({ found, journey, money }: { found: Landing; journey: Journey; money?: string }) {
  const { at, lands, out, light, outLight, sun, bodyMinutes, body, aheadMin, transit, next, home } = found;
  const time = (t: number) => formatTime(iso(t), at);
  const waits = next && Date.parse(next.departAt) > out;
  const sunLine = [...(sun.rises ? [{ t: sun.rises, text: `Sunrise ${time(sun.rises)}` }] : []), ...(sun.sets ? [{ t: sun.sets, text: `Sunset ${time(sun.sets)}` }] : [])].sort((a, b) => a.t - b.t).map((s) => s.text);
  return (
    <>
      <ol className="guide-times">
        <li><b>{time(lands)}</b><span>Land at {placeName(at)}. {LIGHT[light]}</span></li>
        <li><b>{time(out)}</b><span>Out of the airport{next && !waits && `, ${MODE_LABEL[next.mode].toLowerCase()} to ${placeName(next.to)}`}. {LIGHT[outLight]}</span></li>
        {next && waits && <li><b>{formatTime(next.departAt, next.from)}</b><span>{MODE_LABEL[next.mode]} to {placeName(next.to)}</span></li>}
        {next && home && <li><b>{formatTime(iso(home), journey.to)}</b><span>At the door. {LIGHT[lightAt(home, journey.to)]}</span></li>}
      </ol>
      <dl className="facts">
        <div><dt>Your body’s clock</dt><dd>{clockOf(bodyMinutes)}, {BODY[body]}</dd></div>
        <div><dt>Clock change</dt><dd>{aheadMin === 0 ? 'None' : `${formatDuration(Math.abs(aheadMin))} ${aheadMin > 0 ? 'ahead' : 'behind'}`}</dd></div>
        {sunLine.length > 0 && <div><dt>Sun</dt><dd>{sunLine.join(', ')}</dd></div>}
        {transit && (
          <div>
            <dt>Transit{transit.assumed && ', assumed hours'}</dt>
            <dd>{transit.running ? (transit.first === '00:00' && transit.last === '23:59' ? 'Runs all night' : `Running, last one in ${formatDuration(transit.minutes)}`) : `${next?.mode === 'transit' ? 'Night service only, the rest starts' : 'Shut, first one'} in ${formatDuration(transit.minutes)}`}</dd>
          </div>
        )}
        {money && <div><dt>Money</dt><dd>{money}</dd></div>}
      </dl>
    </>
  );
}

/* --- Jet lag --- */

function lagInShort({ kind, aheadHours, direction, days }: JetLagPlan): string {
  if (kind === 'none') return 'Too little to matter';
  if (kind === 'stay-home') return 'Short stay: keep to the time at home';
  return `About ${days} ${days === 1 ? 'day' : 'days'}, moving ${direction}${Math.abs(aheadHours) >= 11 ? '' : ` by ${formatDuration(Math.round(Math.abs(aheadHours) * 60))}`}`;
}

function LagPlan({ plan, from, to, habit, onHabit }: { plan: JetLagPlan; from: Place; to: Place; habit: SleepHabit; onHabit: (habit: SleepHabit) => void }) {
  const span = ({ from: a, to: b }: { from: number; to: number }, place: Place) => `${formatTime(iso(a), place)} to ${formatTime(iso(b), place)}`;
  /** The day that a night belongs to, for bedtimes on both sides of midnight. */
  const day = (time: number, place: Place) => formatDate(iso(time - DAY / 2), place);
  return (
    <>
      <div className="sleep-habit">
        <label>Usual bedtime <input type="time" value={habit.bed} onChange={(e) => e.target.value && onHabit({ ...habit, bed: e.target.value })} /></label>
        <label>Usual waking time <input type="time" value={habit.wake} onChange={(e) => e.target.value && onHabit({ ...habit, wake: e.target.value })} /></label>
      </div>
      {plan.homeNight && <p>Sleep {span(plan.homeNight, to)} there. That is your night at home.</p>}
      {plan.before.length > 0 && (
        <>
          <h4>Before you go</h4>
          <ul className="guide-list">{plan.before.map((night) => <li key={night.from}><p><b>Night of {day(night.from, from)}</b><span>Sleep {span(night, from)}</span></p></li>)}</ul>
        </>
      )}
      {plan.flights.length > 0 && (
        <>
          <h4>On the way</h4>
          <ul className="guide-list">
            {plan.flights.map(({ from: a, to: b, sleep, layover }) => (
              <li key={a + b}>
                <p><b>{a} to {b}</b><span>{sleep ? `Sleep from ${about(sleep.afterMin)} after take-off, for ${about(sleep.minutes)}` : 'Stay awake. A nap of 20 to 30 minutes is fine'}</span></p>
                {layover && <p><b>In {layover.code}</b><span>{layover.rest ? 'Night where you are going, so rest' : `Stay awake. ${layover.coffee ? 'Coffee is fine' : 'No more coffee'}`}</span></p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {plan.after.length > 0 && (
        <>
          <h4>After you land</h4>
          <div className="lag-days">
            {plan.after.map((d) => (
              <dl key={d.day}>
                <div className="lag-day"><dt>{d.day === 0 ? 'Arrival' : `Day ${d.day + 1}`}</dt><dd>{day(d.sleep.from, to)}</dd></div>
                {d.restUntil && <div><dt>First, sleep</dt><dd>Until {formatTime(iso(d.restUntil), to)}</dd></div>}
                <div><dt>{d.daylight?.indoors ? 'Bright indoor light' : 'Get daylight'}</dt><dd>{d.daylight ? span(d.daylight, to) : 'Any time'}</dd></div>
                <div><dt>Keep out of bright light</dt><dd>{d.shade ? span(d.shade, to) : 'No need'}</dd></div>
                <div><dt>Last coffee</dt><dd>{d.coffeeUntil ? formatTime(iso(d.coffeeUntil), to) : 'None today'}</dd></div>
                <div><dt>Sleep</dt><dd>{span(d.sleep, to)}</dd></div>
              </dl>
            ))}
          </div>
        </>
      )}
      <p className="small">General guidance from <a href={JET_LAG_SOURCE} target="_blank" rel="noreferrer">CDC’s advice on jet lag</a>, not medical advice. Ask a doctor first if you take medicines or have a sleep or heart condition.</p>
    </>
  );
}

/* --- All three --- */

const HABIT_KEY = 'sleepHabit';
function savedHabit(): SleepHabit {
  try {
    const found = JSON.parse(localStorage.getItem(HABIT_KEY) ?? 'null') as SleepHabit | null;
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (found && clock.test(found.bed) && clock.test(found.wake)) return found;
  } catch { /* Nothing was saved, or it cannot be read. */ }
  return USUAL_SLEEP;
}

/** `itinerary` lets the way back start from how far the body got while away. */
export function FlightGuide({ journey, itinerary }: { journey: Journey; itinerary: Itinerary }) {
  const airports = useAirports(journey.segments);
  const [habit, setHabit] = useState(savedHabit);
  const found = landing(journey);
  if (!found) return null;
  const flight = journey.segments.findLast((s) => s.mode === 'flight')!;
  const seats = journey.segments.flatMap((s) => flownLegs(s, airports)).flatMap((flown) => {
    const advice = seatSide(flown);
    return advice ? [{ leg: flown.leg, advice }] : [];
  });
  const [out, back] = itinerary.journeys;
  const plan = jetLag(journey, { habit, airports, ...(journey.direction === 'return' ? { outbound: out! } : back?.direction === 'return' ? { comesBack: back.departAt } : {}) });
  const changeHabit = (next: SleepHabit) => {
    setHabit(next);
    try { localStorage.setItem(HABIT_KEY, JSON.stringify(next)); } catch { /* It still applies until the page closes. */ }
  };
  const currency = localMoney(journey, flight.to);
  const { rates } = itinerary;
  const mine = itinerary.request.currency;
  const money = currency && currency !== mine && rates[currency] && rates[mine]
    ? `1 ${mine} is about ${new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumSignificantDigits: 3 }).format(rates[currency]! / rates[mine]!)}` : undefined;
  return (
    <section className="flight-guide" aria-label="Guide to the flight">
      <h3>On board and after landing</h3>
      {seats.length > 0 && <details><summary><b>Best window</b><span>{seatInShort(seats)}</span></summary><SeatSides seats={seats} /></details>}
      <details><summary><b>When you land</b><span>{formatTime(iso(found.lands), found.at)}, {LIGHT[found.light].toLowerCase()}. Your body thinks {clockOf(found.bodyMinutes)}</span></summary><LandingFacts found={found} journey={journey} money={money} /></details>
      {plan && (plan.kind === 'none'
        ? <p className="guide-row"><b>Jet lag</b><span>{lagInShort(plan)}</span></p>
        : <details><summary><b>Jet lag</b><span>{lagInShort(plan)}</span></summary><LagPlan plan={plan} from={journey.from} to={flight.to} habit={habit} onHabit={changeHabit} /></details>)}
    </section>
  );
}

/** The money that cabs and transit there are priced in. */
const localMoney = (journey: Journey, at: Place): string | undefined =>
  journey.segments.findLast((s) => s.mode !== 'flight' && s.mode !== 'walk' && s.from.countryCode === at.countryCode)?.fare.currency;
