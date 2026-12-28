/** The plan as single steps in plain words, for someone who rarely flies and has only the paper. */
import { flownLegs, type AirportSpots } from './flightPath.ts';
import { languageAt, type Language, type StepWords } from './phrases.ts';
import { SCHENGEN } from './schengen.ts';
import type { Journey, Place, Segment } from './types.ts';

interface Moment { iso: string; timeZone: string }

export interface CardStep {
  words: StepWords;
  /** When to start it. Missing for a step that simply comes next. */
  at?: Moment;
  /** The large line: a place, an address or a flight. */
  what?: string;
  /** The place a flight or ride goes to, when `what` is not that. */
  to?: string;
  lands?: Moment;
  /** The service to look for, such as a train company or the next flight. */
  service?: string;
  reference?: string;
}

const named = (p: Place) => (p.code && p.kind === 'airport' ? `${p.label} (${p.code})` : p.label);
const samePassportArea = (a = '', b = '') => a === b || (SCHENGEN.has(a) && SCHENGEN.has(b));

/** Airports with US passport control and customs before the flight, so bags go through to the end. */
const PRECLEARED = new Set('DUB SNN AUH BDA NAS AUA YYZ YVR YUL YYC YEG YOW YHZ YWG'.split(' '));
/** Bags are not checked through where a country makes everyone clear customs at the first airport. */
const collectsAtStop = (left: string, from = '', at = '', to = '') => from !== at && ((at === 'US' && !PRECLEARED.has(left)) || ((at === 'IN' || at === 'CN') && to === at));

export function cardSteps(journey: Journey, references: Record<string, string> = {}, airports: AirportSpots = {}): CardStep[] {
  const steps: CardStep[] = [];
  const { segments } = journey;
  segments.forEach((s, i) => {
    const reference = references[s.id] ? { reference: references[s.id]! } : {};
    if (s.mode !== 'flight') {
      steps.push({ words: s.mode, at: { iso: s.departAt, timeZone: s.from.timeZone }, what: named(s.to), ...(s.mode === 'cab' || s.mode === 'walk' ? {} : { service: s.serviceName }), ...reference });
      return;
    }
    const legs = flownLegs(s, airports);
    const country = (code: string) => (code === s.from.code ? s.from.countryCode : code === s.to.code ? s.to.countryCode : airports[code]?.countryCode);
    const moment = (time: number, code: string): Moment | undefined => {
      const timeZone = code === s.from.code ? s.from.timeZone : code === s.to.code ? s.to.timeZone : airports[code]?.timeZone;
      return timeZone ? { iso: new Date(time).toISOString(), timeZone } : undefined;
    };
    const previous = segments[i - 1];
    steps.push({
      words: s.from.countryCode === s.to.countryCode ? 'counterHome' : 'counter', ...(previous ? { at: { iso: previous.arriveAt, timeZone: s.from.timeZone } } : {}),
      what: legs[0]?.leg.airline ?? s.serviceName, ...reference,
    });
    steps.push({ words: 'security' });
    legs.forEach(({ leg, departs, arrives }, n) => {
      const [at, lands] = [moment(departs, leg.from.code), moment(arrives, leg.to.code)];
      steps.push({ words: 'board', ...(at ? { at } : {}), what: leg.number ?? leg.airline, to: `${leg.to.name} (${leg.to.code})`, ...(lands ? { lands } : {}) });
      const next = legs[n + 1]?.leg;
      if (!next) return;
      const collects = s.stops?.[n]?.separateTickets || collectsAtStop(leg.from.code, country(leg.from.code), country(leg.to.code), country(next.to.code));
      steps.push({ words: collects ? 'changeBags' : 'change', what: `${leg.to.name} (${leg.to.code})`, service: next.number ?? next.airline });
    });
    // After a change inside the country or passport area, control was at the stop.
    const last = legs.at(-1)?.leg;
    const from = last ? country(last.from.code) ?? s.from.countryCode : s.from.countryCode;
    steps.push({ words: samePassportArea(from, s.to.countryCode) ? 'bags' : 'passport', what: named(s.to) });
  });
  steps.push({ words: 'arrived', at: { iso: journey.arriveAt, timeZone: journey.to.timeZone }, what: named(journey.to) });
  return steps;
}

/** The languages that people along the way read, apart from English and the traveller's own. The end of the trip comes first. */
export function staffLanguages(segments: Segment[], reads: Language, airports: AirportSpots = {}): Language[] {
  const places = segments.flatMap((s) => [s.from, ...(s.flights ?? []).slice(1).map((f) => ({ code: f.from.code, countryCode: airports[f.from.code]?.countryCode ?? '' })), s.to]);
  // A door has no airport code to tell its region by, so the airports speak for it when there are any.
  const known = places.some((p) => p.code) ? places.filter((p) => p.code) : places;
  return [...new Set(known.reverse().map(languageAt))].filter((l) => l !== 'en' && l !== reads).slice(0, 2);
}
