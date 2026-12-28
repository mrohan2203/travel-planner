/** The band at the top: a map of the world before a trip is planned, then the trip's own route and its details. */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Itinerary, TripRequest } from '../../shared/types.ts';
import { clockDate } from './format.ts';
import { greatCircle, RAD, useAirports, useLand, type Spot } from './mapMath.ts';
import { ANY_TIME, cabinOf, CABINS, goesTo, legsOf } from '../../shared/trip.ts';
import { BAGS, TRIP_TYPES } from './TripForm.tsx';

interface Hop { from: Spot; to: Spot; ground?: boolean }
interface Pin { at: Spot; name: string }
interface Padding { top: number; right: number; bottom: number; left: number }

/** Shorter trips than this do not show on a map of coastlines. */
const SHORTEST_KM = 250;
const KM_PER_DEGREE = 111.2;

export const kmBetween = (a: Spot, b: Spot) => greatCircle(a, b).reduce((sum, [lon, lat], i, line) => {
  const [lon0, lat0] = line[Math.max(0, i - 1)]!;
  return sum + Math.hypot((lon - lon0) * Math.cos(lat * RAD), lat - lat0) * KM_PER_DEGREE;
}, 0);

/** Draws the coastline and the hops, scaled to fit `frame` or the hops themselves inside the padding. */
function Map({ hops, pins = [], frame, pad, className, label }: {
  hops: Hop[]; pins?: Pin[]; frame?: [Spot, Spot]; pad: (width: number, height: number) => Padding; className: string; label?: string;
}) {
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

  const [width, height] = size;
  const drawn = useMemo(() => {
    if (!width || !height) return null;
    // Each hop carries on from the longitude where the one before it ended.
    let end: number | undefined;
    const lines = hops.map(({ from, to, ground }) => {
      const line = greatCircle(from, to);
      const shift = end === undefined ? 0 : 360 * Math.round((end - line[0]![0]) / 360);
      if (!frame) end = line.at(-1)![0] + shift;
      return { ground, line: line.map(([lon, lat]): Spot => [lon + shift, lat]) };
    });
    const all = frame ?? lines.flatMap((l) => l.line);
    const [lons, lats] = [all.map((p) => p[0]), all.map((p) => p[1])];
    const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
    const squeeze = Math.cos(((south + north) / 2) * RAD);
    const p = pad(width, height);
    const [roomX, roomY] = [width - p.left - p.right, height - p.top - p.bottom];
    const [byWidth, byHeight] = [roomX / Math.max(1, (east - west) * squeeze), roomY / Math.max(1, north - south)];
    const scale = frame ? Math.max(byWidth, byHeight) : Math.min(byWidth, byHeight);
    const [midX, midY] = [p.left + roomX / 2, p.top + roomY / 2];
    const xy = (lon: number, lat: number): [number, number] => [midX + (lon - (west + east) / 2) * squeeze * scale, midY - (lat - (south + north) / 2) * scale];
    const path = (line: Spot[]) => line.map(([lon, lat], i) => `${i ? 'L' : 'M'}${xy(lon, lat).map((n) => n.toFixed(1)).join(' ')}`).join('');

    const coast = [-360, 0, 360].flatMap((shift) => land.map((ring) => {
      const points: [number, number][] = [];
      for (let i = 0; i < ring.length; i += 2) points.push(xy(ring[i]! / 100 + shift, ring[i + 1]! / 100));
      const seen = points.some(([x]) => x > 0) && points.some(([x]) => x < width) && points.some(([, y]) => y > 0) && points.some(([, y]) => y < height);
      return seen ? `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}z` : '';
    })).join('');

    // A name goes where it fits: above, below, right or left. One that fits nowhere is left out.
    const spots = pins.map(({ at: [lon, lat], name }) => {
      const near = lines.flatMap((l) => [l.line[0]!, l.line.at(-1)!]).find((q) => Math.abs((((q[0] - lon) % 360) + 360) % 360) < 1e-6 && q[1] === lat);
      return { name, at: xy(near?.[0] ?? lon, lat) };
    });
    const taken = spots.map(({ at: [x, y] }) => [x - 5, y - 5, x + 5, y + 5]);
    const names = spots.flatMap(({ name, at: [x, y] }) => {
      if (!name) return [];
      const w = name.length * 9 + 4;
      const place = ([[x, y - 12, 'middle'], [x, y + 23, 'middle'], [x + 11, y + 5, 'start'], [x - 11, y + 5, 'end']] as const).find(([tx, ty, anchor]) => {
        const left = anchor === 'middle' ? tx - w / 2 : anchor === 'start' ? tx : tx - w;
        const box = [left, ty - 13, left + w, ty + 3];
        if (left < 4 || left + w > width - 4 || box[1]! < 2 || ty > height - 4) return false;
        if (taken.some((t) => box[0]! < t[2]! && box[2]! > t[0]! && box[1]! < t[3]! && box[3]! > t[1]!)) return false;
        taken.push(box);
        return true;
      });
      return place ? [{ name, x: place[0], y: place[1], anchor: place[2] }] : [];
    });
    return { coast, lines: lines.map(({ line, ground }) => ({ d: path(line), ground })), spots, names };
  }, [width, height, land, hops, pins, frame, pad]);

  return (
    <svg ref={svg} className={`map ${className}`} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      {drawn && (
        <>
          <path className="land" d={drawn.coast} />
          {drawn.lines.map(({ d, ground }, i) => <path key={i} className={ground ? 'hop ground' : 'hop'} d={d} />)}
          {drawn.spots.map(({ at: [x, y] }, i) => <circle key={i} className="pin" cx={x} cy={y} r="4.5" />)}
          {drawn.names.map(({ name, x, y, anchor }) => <text key={name} x={x} y={y} textAnchor={anchor}>{name}</text>)}
        </>
      )}
    </svg>
  );
}

/** The Pacific is on the left, under the headline, so that no route runs through the words. Some long-haul routes that airlines fly, as decoration. */
const CITY = { newYork: [-73.8, 40.6], london: [-0.5, 51.5], dubai: [55.4, 25.3], singapore: [104, 1.4], sydney: [151.2, -33.9], johannesburg: [28.2, -26.1], saoPaulo: [-46.5, -23.4], delhi: [77.1, 28.6] } satisfies Record<string, Spot>;
const WORLD_HOPS: Hop[] = ([['newYork', 'london'], ['london', 'dubai'], ['dubai', 'singapore'], ['singapore', 'sydney'], ['london', 'johannesburg'], ['saoPaulo', 'london'], ['dubai', 'delhi'], ['newYork', 'saoPaulo']] as const)
  .map(([a, b]) => ({ from: CITY[a], to: CITY[b] }));
const WORLD_PINS: Pin[] = Object.values(CITY).map((at) => ({ at, name: '' }));
const WORLD: [Spot, Spot] = [[-240, -48], [130, 72]];
const NO_PADDING = () => ({ top: 0, right: 0, bottom: 0, left: 0 });

export const WorldMap = () => <Map className="world" hops={WORLD_HOPS} pins={WORLD_PINS} frame={WORLD} pad={NO_PADDING} />;

/** On a wide screen the map runs behind the trip's name, so the route keeps to the right of it. */
const besideName = (width: number, height: number): Padding =>
  width < 768 ? { top: 34, right: 30, bottom: 30, left: 30 } : { top: Math.min(48, height / 5), right: Math.max(48, (width - 1152) / 2 + 24) + 110, bottom: 36, left: Math.max(24, (width - 1152) / 2) + 560 };

/** The journeys on a map. Left out for a trip within one region, where the coastline says nothing. */
/** Before the plan is there, it shows the way from door to door. */
export function RouteMap({ itinerary, request }: { itinerary: Itinerary | null; request: TripRequest }) {
  const segments = useMemo(() => itinerary?.journeys.flatMap((j) => j.segments) ?? [], [itinerary]);
  const airports = useAirports(segments);

  const { hops, pins } = useMemo(() => {
    const spot = ({ lon, lat }: { lon: number; lat: number }): Spot => [lon, lat];
    if (!itinerary) {
      const ways = legsOf(request).map((leg): Hop => ({ from: spot(leg.origin), to: spot(leg.destination) }));
      return { hops: ways, pins: ways.flatMap((way) => [way.from, way.to]).map((at) => ({ at, name: '' })) };
    }
    const names: Record<string, Spot> = {};
    const all = segments.flatMap((s): Hop[] => {
      const ends = { from: spot(s.from), to: spot(s.to) };
      if (s.mode !== 'flight') {
        if (s.mode === 'train') { names[s.from.label] = ends.from; names[s.to.label] = ends.to; }
        return [{ ...ends, ground: true }];
      }
      const legs = s.flights ?? [];
      const stops = legs.slice(1).map((f) => airports[f.from.code]);
      if (s.from.code) names[s.from.code] = ends.from;
      if (s.to.code) names[s.to.code] = ends.to;
      if (stops.some((stop) => !stop)) return [ends];
      legs.slice(1).forEach((f, i) => { names[f.from.code] = spot(stops[i]!); });
      const line = [ends.from, ...stops.map((stop) => spot(stop!)), ends.to];
      return line.slice(1).map((to, i) => ({ from: line[i]!, to }));
    });
    return { hops: all, pins: Object.entries(names).map(([name, at]) => ({ name, at })) };
  }, [itinerary, segments, request, airports]);

  if (!hops.length || Math.max(...hops.map((h) => kmBetween(h.from, h.to))) < SHORTEST_KM) return null;
  return <Map className="route-map" hops={hops} pins={pins} pad={besideName} label={itinerary ? `Map of the route: ${pins.map((p) => p.name).join(', ')}` : 'Map of the way there'} />;
}

/** What was asked for, in place of the form. */
export function TripSummary({ request: r, editing, onEdit }: { request: TripRequest; editing: boolean; onEdit: () => void }) {
  const day = (date: string) => clockDate(`${date}T12:00`);
  const clock = (time: string) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(new Date(`2000-01-01T${time}Z`));
  const bags = BAGS.find(([, b]) => b?.cabin === r.bags?.cabin && b?.checked === r.bags?.checked)?.[0];
  const facts = [
    r.more ? legsOf(r).map((leg) => day(leg.departDate)).join(', ') : r.returnDate ? `${day(r.departDate)} to ${day(r.returnDate)}` : day(r.departDate),
    r.arriveBy ? `Be there by ${clock(r.arriveBy)}` : r.earliestTime !== ANY_TIME && `Leave after ${clock(r.earliestTime)}`,
    TRIP_TYPES[r.tripType], partyText(partyOf(r)), cabinOf(r) !== 'economy' && CABINS[cabinOf(r)], bags, r.currency,
  ].filter(Boolean);
  return (
    <div className="trip-summary">
      <div>
        <p className="trip-name">{r.origin.label} <span>to</span> {goesTo(r)}</p>
        <ul>{facts.map((f) => <li key={f as string}>{f}</li>)}</ul>
      </div>
      <button type="button" className="on-band" aria-expanded={editing} onClick={onEdit}>{editing ? 'Close' : 'Edit trip'}</button>
    </div>
  );
}
