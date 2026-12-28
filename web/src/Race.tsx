/** Plays two ways to make the trip side by side on a map, from the same moment at the door. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { racer, racerAt, timeSpent, type Racer } from '../../shared/race.ts';
import type { Itinerary, Rival, Segment } from '../../shared/types.ts';
import { getRivals } from './api.ts';
import { FLIGHT_LABEL, formatDuration, formatMoney, stopsLabel } from './format.ts';
import { fitMap, greatCircle, landInView, useAirports, useLand, type Spot } from './mapMath.ts';

const PLAY_MS = 14_000;
/** A video ends on the result for this long. */
const HOLD_MS = 2_500;
/** The same colours in light and dark, because the replay is also a video. */
const COLOUR = { sea: '#13265c', land: '#23418f', text: '#ffffff', soft: '#b9c8f2', track: '#0d1b45', lanes: ['#ffffff', '#ffb84d'] } as const;
const DOING = { walk: 'walking', cab: 'in a cab', transit: 'on transit', train: 'on the train', flight: 'flying', wait: 'waiting' } as const;

const BY = { walk: 'on foot', cab: 'by cab', transit: 'by transit', train: 'by train', flight: 'by plane' } as const;

const wayName = (segments: Segment[]) => {
  const flight = segments.find((s) => s.mode === 'flight');
  return flight ? `${[...new Set((flight.flights ?? []).map((f) => f.airline))].join(' and ') || flight.serviceName}, ${stopsLabel(flight.flights ?? [])}` : BY[segments.reduce((a, b) => (b.distanceKm > a.distanceKm ? b : a)).mode];
};

/** Every way there is to race: the flights on offer, and the trip by another kind of transport. */
export function waysToRace(itinerary: Itinerary, rivals: Rival[]): Rival[] {
  const journey = itinerary.journeys[0]!;
  const options = journey.flightOptions ?? [];
  const others = options.filter((o) => o.id !== journey.flightOptionId).map((o) => ({ name: `${FLIGHT_LABEL[o.labels[0]!]}: ${wayName(o.segments)}`, segments: o.segments }));
  return [{ name: `Your plan: ${wayName(journey.segments)}`, segments: journey.segments }, ...rivals, ...others];
}

interface Scene { racers: [Racer, Racer]; title: string; land: number[][] }

/** Draws one moment. Everything is on the canvas, so that a recording holds it all. */
function draw(canvas: HTMLCanvasElement, { racers, title, land }: Scene, minutes: number): void {
  const c = canvas.getContext('2d')!;
  const { width: w, height: h } = canvas;
  const tall = h > w;
  const unit = tall ? w / 26 : w / 46;
  const font = (size: number, weight = 500) => { c.font = `${weight} ${Math.round(unit * size)}px Geist, system-ui, sans-serif`; };
  const lanesTop = h - unit * 9.4;
  c.fillStyle = COLOUR.sea;
  c.fillRect(0, 0, w, h);

  // Each line carries on from the longitude where the one before it ended.
  const paths = racers.map((r) => {
    let end = r.stages[0]!.start.lon;
    return r.stages.map((s) => {
      const line = greatCircle([s.start.lon, s.start.lat], [s.end.lon, s.end.lat]);
      const turn = 360 * Math.round((end - line[0]![0]) / 360);
      end = line.at(-1)![0] + turn;
      return line.map(([lon, lat]): Spot => [lon + turn, lat]);
    });
  });
  const map = fitMap(paths.flat(2), w, lanesTop, { top: unit * 5.4, right: unit * 3, bottom: unit * 1.6, left: unit * 3 }, 0.5);
  c.fillStyle = COLOUR.land;
  c.beginPath();
  for (const ring of landInView(land, map)) {
    ring.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }
  c.fill();
  // The lanes stand on plain colour, so that land does not run behind the words.
  c.fillStyle = COLOUR.sea;
  c.fillRect(0, lanesTop, w, h - lanesTop);
  c.lineJoin = c.lineCap = 'round';
  racers.forEach((r, lane) => {
    c.strokeStyle = COLOUR.lanes[lane]!;
    paths[lane]!.forEach((line, i) => {
      if (r.stages[i]!.kind === 'wait') return;
      c.beginPath();
      line.forEach((p, n) => { const [x, y] = map.xy(p); if (n) c.lineTo(x, y); else c.moveTo(x, y); });
      c.globalAlpha = 0.5;
      c.lineWidth = unit * 0.16;
      c.setLineDash(r.stages[i]!.kind === 'flight' ? [] : [unit * 0.3, unit * 0.4]);
      c.stroke();
    });
    c.setLineDash([]);
    c.globalAlpha = 1;
  });
  racers.forEach((r, lane) => {
    const { at } = racerAt(r, minutes);
    // The dot has to sit on the same turn of the globe as its line.
    const i = Math.max(0, r.stages.findIndex((s) => minutes < s.to));
    const line = paths[lane]![minutes >= r.minutes ? r.stages.length - 1 : i]!;
    const near = line[Math.floor(line.length / 2)]![0];
    const [x, y] = map.xy([at.lon + 360 * Math.round((near - at.lon) / 360), at.lat]);
    c.beginPath();
    c.arc(x, y, unit * (lane ? 0.55 : 0.75), 0, Math.PI * 2);
    c.fillStyle = COLOUR.lanes[lane]!;
    c.fill();
    c.lineWidth = unit * 0.18;
    c.strokeStyle = COLOUR.sea;
    c.stroke();
  });

  c.textBaseline = 'alphabetic';
  c.fillStyle = COLOUR.text;
  font(1.35, 600);
  c.fillText(title, unit * 1.4, unit * 2.4, w - unit * (tall ? 2.8 : 16));
  font(1.35, 600);
  c.textAlign = tall ? 'left' : 'right';
  c.fillText(`${formatDuration(Math.floor(minutes))} since the door`, tall ? unit * 1.4 : w - unit * 1.4, unit * (tall ? 4.2 : 2.4));
  c.textAlign = 'left';

  const most = Math.max(...racers.map((r) => r.minutes));
  racers.forEach((r, lane) => {
    const top = lanesTop + unit * (0.6 + lane * 4.4);
    const done = minutes >= r.minutes;
    const { stage } = racerAt(r, minutes);
    c.fillStyle = COLOUR.lanes[lane]!;
    font(1, 600);
    const state = done ? `There in ${formatDuration(r.minutes)}` : stage ? DOING[stage.kind] : '';
    c.fillText(r.name, unit * 1.4, top + unit, w - unit * 12.5);
    c.textAlign = 'right';
    font(1, done ? 700 : 500);
    c.fillText(state, w - unit * 1.4, top + unit);
    c.textAlign = 'left';
    const room = w - unit * 2.8;
    const bar = top + unit * 1.6;
    c.fillStyle = COLOUR.track;
    c.fillRect(unit * 1.4, bar, room * (r.minutes / most), unit * 1.1);
    for (const s of r.stages) {
      const until = Math.min(s.to, minutes);
      if (until <= s.from) continue;
      c.globalAlpha = s.kind === 'wait' ? 0.3 : s.kind === 'flight' ? 1 : 0.65;
      c.fillStyle = COLOUR.lanes[lane]!;
      c.fillRect(unit * 1.4 + room * (s.from / most), bar, Math.max(1, room * ((until - s.from) / most) - 2), unit * 1.1);
    }
    c.globalAlpha = 1;
  });
}

/** The first plays everywhere. Some browsers can only make the second, or do not say which kind of MP4 they make. */
const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01F', 'video/webm', 'video/mp4'];
const videoType = (): string | undefined =>
  (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype) ? undefined : VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)));

export function Race({ itinerary }: { itinerary: Itinerary }) {
  const journey = itinerary.journeys[0]!;
  const [rivals, setRivals] = useState<Rival[]>();
  useEffect(() => {
    let stopped = false;
    // Without another kind of transport the flights can still race each other.
    getRivals(itinerary.id).then((r) => { if (!stopped) setRivals(r); }, () => { if (!stopped) setRivals([]); });
    return () => { stopped = true; };
  }, [itinerary.id]);
  const ways = useMemo(() => waysToRace(itinerary, rivals ?? []), [itinerary, rivals]);
  const [chosen, setChosen] = useState<[number, number]>([0, 1]);
  const airports = useAirports(useMemo(() => ways.flatMap((way) => way.segments), [ways]));
  const land = useLand();
  const canvas = useRef<HTMLCanvasElement>(null);
  /** Upright on a phone, which also suits a video sent from one. It keeps its shape, so that a recording does. */
  const [wide] = useState(() => matchMedia('(min-width: 46rem)').matches);
  const [minutes, setMinutes] = useState(0);
  const [state, setState] = useState<'still' | 'playing' | 'recording'>('still');
  const [said, setSaid] = useState('');

  const racers = useMemo(() => {
    const [a, b] = chosen.map((i) => ways[i]);
    return a && b ? [racer(a.name, a.segments, airports), racer(b.name, b.segments, airports)] as [Racer, Racer] : undefined;
  }, [ways, chosen, airports]);
  const most = racers ? Math.max(...racers.map((r) => r.minutes)) : 0;
  // A street address does not belong in a video to share.
  const ends = [journey.segments.find((s) => s.mode === 'flight' || s.mode === 'train')?.from ?? journey.from, journey.segments.findLast((s) => s.mode === 'flight' || s.mode === 'train')?.to ?? journey.to];
  const title = ends.map((p) => (p.kind === 'airport' ? p.code : p.kind === 'address' ? 'Door' : p.label)).join(' to ');
  const scene = useMemo((): Scene | undefined => (racers ? { racers, title, land } : undefined), [racers, title, land]);

  useEffect(() => {
    if (!scene || !canvas.current) return;
    draw(canvas.current, scene, minutes);
  }, [scene, minutes]);

  // Plays by the clock and not by frames, so a slow phone only skips some.
  useEffect(() => {
    if (state === 'still' || !scene) return;
    let frame = 0;
    const type = state === 'recording' ? videoType() : undefined;
    const parts: Blob[] = [];
    let recorder: MediaRecorder | undefined;
    let cancelled = false;
    if (type) {
      recorder = new MediaRecorder(canvas.current!.captureStream(30), { mimeType: type, videoBitsPerSecond: 5_000_000 });
      recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      recorder.onstop = () => {
        if (cancelled) return;
        const [plain] = type.split(';') as [string];
        void deliver(new File(parts, `trip-race.${plain.slice(6)}`, { type: plain })).then(setSaid);
      };
      recorder.start();
    }
    const from = state === 'playing' && minutes < most ? minutes : 0;
    const zero = performance.now() - (from / most) * PLAY_MS;
    const step = (now: number) => {
      const at = Math.min(most, Math.max(0, ((now - zero) / PLAY_MS) * most));
      // Drawing again even when nothing moves keeps the recording going to its end.
      draw(canvas.current!, scene, at);
      if (at < most || (recorder && now - zero < PLAY_MS + HOLD_MS)) { setMinutes(at); frame = requestAnimationFrame(step); return; }
      setMinutes(most);
      setState('still');
      if (recorder?.state === 'recording') recorder.stop();
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      if (recorder?.state === 'recording') { cancelled = true; recorder.stop(); }
    };
    // Where it starts from is read once.
  }, [state, scene, most]);

  if (!rivals) return <section className="best-day race"><h2>Race your routes</h2><p role="status">Looking for another way to make this trip…</p></section>;
  if (!racers) return <section className="best-day race"><h2>Race your routes</h2><p>Only one way to make this trip was found, so there is nothing to race it against.</p></section>;

  const choose = (lane: 0 | 1, way: number) => {
    setState('still');
    setMinutes(0);
    setSaid('');
    // Two of the same would be no race, so they change places.
    setChosen((now) => (now[1 - lane] === way ? [now[1], now[0]] : lane ? [now[0], way] : [way, now[1]]));
  };
  const [first, second] = [...racers].sort((a, b) => a.minutes - b.minutes) as [Racer, Racer];
  const cheaper = first.cost.amountMinor <= second.cost.amountMinor ? first : second;
  const saves = { ...first.cost, amountMinor: Math.abs(first.cost.amountMinor - second.cost.amountMinor) };
  const short = (r: Racer) => r.name.split(':')[0]!;
  return (
    <section className="best-day race">
      <h2>Race your routes</h2>
      <div className="race-pick">
        {([0, 1] as const).map((lane) => (
          <label key={lane}><span className={`lane lane-${lane}`} aria-hidden="true" /> {lane ? 'Against' : 'Race'}
            <select value={chosen[lane]} disabled={state === 'recording'} onChange={(e) => choose(lane, Number(e.target.value))}>{ways.map((way, i) => <option key={i} value={i}>{way.name}</option>)}</select>
          </label>
        ))}
      </div>
      <canvas ref={canvas} width={wide ? 1280 : 720} height={wide ? 720 : 960} role="img" aria-label={`Map of both routes, ${formatDuration(Math.floor(minutes))} after leaving`} />
      <div className="race-controls">
        <button type="button" className="secondary" disabled={state === 'recording'} onClick={() => setState(state === 'playing' ? 'still' : 'playing')}>{state === 'playing' ? 'Pause' : minutes >= most ? 'Play again' : 'Play'}</button>
        <input type="range" aria-label="Time since leaving" aria-valuetext={formatDuration(Math.floor(minutes))} min={0} max={most} value={minutes} disabled={state === 'recording'} onChange={(e) => { setState('still'); setMinutes(Number(e.target.value)); }} />
        {videoType() && <button type="button" className="secondary" disabled={state === 'recording'} onClick={() => { setSaid(''); setState('recording'); }}>{state === 'recording' ? 'Recording…' : 'Save as video'}</button>}
      </div>
      <p role="status">{said}</p>
      <p className="race-result">
        <b>{first.minutes === second.minutes ? 'They arrive together.' : `${short(first)} arrives first, by ${formatDuration(second.minutes - first.minutes)}.`}</b>{' '}
        {saves.amountMinor > 0 && `${short(cheaper)} costs ${first.live && second.live ? '' : 'about '}${formatMoney(saves)} less.`}
      </p>
      <table>
        <thead><tr><th scope="col"><span className="sr-only">Route</span></th><th scope="col">Door to door</th><th scope="col">Flying</th><th scope="col">Other rides</th><th scope="col">Waiting</th><th scope="col">Cost</th></tr></thead>
        <tbody>
          {racers.map((r, lane) => {
            const spent = timeSpent(r);
            return (
              <tr key={lane}>
                <th scope="row"><span className={`lane lane-${lane}`} aria-hidden="true" /> {short(r)}</th>
                <td data-name="Door to door">{formatDuration(r.minutes)}</td>
                {([['Flying', spent.flying], ['Other rides', spent.moving], ['Waiting', spent.waiting]] as const).map(([what, m]) => <td key={what} data-name={what}>{m ? formatDuration(m) : 'None'}</td>)}
                <td data-name="Cost">{r.live ? '' : 'About '}{formatMoney(r.cost)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Hands the video to the phone's share sheet, or saves it on a computer. */
async function deliver(file: File): Promise<string> {
  if (matchMedia('(hover: none)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return '';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return '';
      // Some phones want a fresh tap before sharing, so save it instead.
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return `Saved ${file.name}.`;
}
