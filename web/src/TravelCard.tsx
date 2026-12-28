/** A large-print card with each step of the trip and phrases to point at, for someone who travels with only the paper. */
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { stepIn, LANGUAGES, languageAt, phraseIn, PHRASE_KEYS, type Language } from '../../shared/phrases.ts';
import { cardSteps, staffLanguages } from '../../shared/travelCard.ts';
import type { Itinerary, Journey } from '../../shared/types.ts';
import { formatDate, formatTime, placeName } from './format.ts';
import { afterClosing } from './motion.ts';
import { useAirports } from './mapMath.ts';

interface Details { name: string; reads: Language; contact: string; phone: string }

const direction = (language: Language) => ({ lang: language, dir: language === 'ar' ? 'rtl' as const : 'ltr' as const });

/** Text in the traveller's language, with English under it when that is another one. */
const Both = ({ language, text }: { language: Language; text: (language: Language) => string }) => (
  <>
    <span className="own" {...direction(language)}>{text(language)}</span>
    {language !== 'en' && <span className="english" lang="en">{text('en')}</span>}
  </>
);

function Card({ journey, references, details: { name, reads, contact, phone } }: { journey: Journey; references?: Record<string, string>; details: Details }) {
  const airports = useAirports(journey.segments);
  const steps = cardSteps(journey, references, airports);
  const staff = staffLanguages(journey.segments, reads, airports);
  const phrases = PHRASE_KEYS.filter((key) => (key !== 'call' || phone) && (key !== 'driver' || journey.to.kind === 'address') && (journey.segments.some((s) => s.mode === 'flight') || !['gate', 'missed', 'bag'].includes(key)));
  const others = [...new Set<Language>([...staff, 'en'])].filter((l) => l !== reads);
  return (
    <article className="paper">
      <header>
        <h2>{journey.from.label} <span>to</span> {journey.to.label}</h2>
        {name && <p className="who">{name}</p>}
        {phone && <p className="call">☎ {contact && `${contact}: `}<b>{phone}</b></p>}
      </header>
      <ol>
        {steps.map((s, i) => (
          <li key={i} className={s.words}>
            <span className="number">{i + 1}</span>
            <div>
              {s.at && <p className="when"><b>{formatTime(s.at.iso, s.at)}</b> {formatDate(s.at.iso, s.at)}</p>}
              <p className="do"><Both language={reads} text={(l) => stepIn(s.words, l)} /></p>
              {s.what && <p className="what">{s.what}</p>}
              {s.service && <p className="to">{s.words === 'change' || s.words === 'changeBags' ? '✈ ' : ''}{s.service}</p>}
              {s.to && <p className="to">→ {s.to}{s.lands && `, ${formatTime(s.lands.iso, s.lands)}`}</p>}
              {s.reference && <p className="to"># <b>{s.reference}</b></p>}
            </div>
          </li>
        ))}
      </ol>
      <section className="point">
        <ul>
          {phrases.map((key) => (
            <li key={key}>
              {others.map((l, i) => <p key={l} className={i ? 'also' : 'theirs'} {...direction(l)}>{phraseIn(key, l)}</p>)}
              <p className={others.length ? 'mine' : 'theirs'} {...direction(reads)}>{phraseIn(key, reads)}</p>
              {key === 'driver' && <p className="what">{placeName(journey.to)}</p>}
              {key === 'call' && <p className="what">{contact} {phone}</p>}
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}

export function TravelCard({ itinerary, references }: { itinerary: Itinerary; references?: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="secondary" onClick={() => setOpen(true)}>Print a travel card</button>
      {open && createPortal(<CardDialog itinerary={itinerary} references={references} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function CardDialog({ itinerary, references, onClose }: { itinerary: Itinerary; references?: Record<string, string>; onClose: () => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [details, setDetails] = useState<Details>(() => {
    // Most likely the language of one end of the trip.
    const { from, segments } = itinerary.journeys[0]!;
    return { name: '', reads: languageAt({ countryCode: from.countryCode, code: segments.find((s) => s.from.code)?.from.code }), contact: '', phone: '' };
  });
  const [side, setSide] = useState(0);
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  const set = (change: Partial<Details>) => setDetails((now) => ({ ...now, ...change }));
  const { journeys } = itinerary;
  return (
    <dialog ref={dialog} className="card-dialog" aria-labelledby={`${id}-title`} onClose={() => void afterClosing(dialog.current!).then(onClose)}>
      <div className="card-controls">
        <div className="reach-title"><h2 id={`${id}-title`}>Travel card</h2><button type="button" className="quiet" onClick={onClose}>Close</button></div>
        <p>Large print, one step at a time, for someone who rarely flies. It works on paper, with no phone.</p>
        <div className="options">
          <div className="field"><label htmlFor={`${id}-reads`}>They read</label><select id={`${id}-reads`} value={details.reads} onChange={(e) => set({ reads: e.target.value as Language })}>{Object.entries(LANGUAGES).map(([code, l]) => <option key={code} value={code}>{l.name}{l.own !== l.name && `, ${l.own}`}</option>)}</select></div>
          <div className="field"><label htmlFor={`${id}-name`}>Their name</label><input id={`${id}-name`} maxLength={60} autoComplete="off" value={details.name} onChange={(e) => set({ name: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${id}-contact`}>Who to call</label><input id={`${id}-contact`} maxLength={60} autoComplete="off" value={details.contact} onChange={(e) => set({ contact: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${id}-phone`}>Phone, with country code</label><input id={`${id}-phone`} type="tel" maxLength={30} autoComplete="off" value={details.phone} onChange={(e) => set({ phone: e.target.value })} /></div>
          {journeys.length > 1 && <div className="field"><label htmlFor={`${id}-side`}>Card for</label><select id={`${id}-side`} value={side} onChange={(e) => setSide(Number(e.target.value))}><option value={0}>Going</option><option value={1}>Coming back</option></select></div>}
          <button type="button" className="primary" onClick={() => print()}>Print</button>
        </div>
        <p className="notice">Claude translated the phrases, and no native speaker has checked them. Have someone who reads the language look over the card first.</p>
        {journeys[side]!.segments.some((s) => s.mode === 'transit' && s.alternative) && <p className="small">This plan uses transit. If a cab is easier for them, switch to it in the plan first.</p>}
        <p className="small">The name and phone number stay on this page and are not saved. Ask the airline for a helper at the airport, best 48 hours ahead.</p>
      </div>
      <Card journey={journeys[side]!} references={references} details={details} />
    </dialog>
  );
}
