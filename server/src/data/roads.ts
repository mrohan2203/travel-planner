/**
 * Estimates road distance without a routing service, and tells when the sea is
 * in the way. It lays a grid of 1 to 3 km squares over the area, marks the land,
 * and finds the shortest path that stays on it. Channels up to about 6 km wide
 * count as crossable (a bridge or car ferry); wider ones need a row in
 * groundLinks.ts. A real routing API can replace roadDistanceKm().
 */
import { readFileSync } from 'node:fs';
import { distanceKm, type Point } from '../util/geo.ts';
import { FIXED_LINKS } from './groundLinks.ts';

/** Longest leg worth checking. It must not be below cabLimitKm or transitLimitKm. */
const MAX_LEG_KM = 700;
const CLOSE_CHANNELS_KM = 3; // on each shore
/** The outlines are simplified, so an address on the seafront can fall just offshore. */
const COAST_TOLERANCE_KM = 4;
/** Give up when the way round is longer than this: people would fly or sail instead. */
const MAX_DETOUR = 3;
const MAX_EXTRA_KM = 60;
/** Roads bend more than a grid path does. */
const ROAD_FACTOR = 1.15;

const KM_PER_DEGREE = 111.2;

interface Outline {
  ring: [number, number][];
  minLat: number;
  maxLat: number;
}

const LAND: Outline[] = (
  JSON.parse(readFileSync(new URL('./land.json', import.meta.url), 'utf8')) as [number, number][][]
).map((ring) => {
  const lats = ring.map((p) => p[1]);
  return { ring, minLat: Math.min(...lats), maxLat: Math.max(...lats) };
});

const cache = new Map<string, number | undefined>();

/** Road distance in km, or undefined when there is no sensible way by land. */
export function roadDistanceKm(a: Point, b: Point): number | undefined {
  const key = [a.lat, a.lon, b.lat, b.lon].map((n) => n.toFixed(3)).join();
  if (cache.has(key)) return cache.get(key);
  if (cache.size >= 5000) cache.clear();
  const direct = distanceKm(a, b);
  const path = direct > MAX_LEG_KM ? undefined : landPathKm(a, b, direct);
  const result = path === undefined ? undefined : Math.max(path, direct) * ROAD_FACTOR;
  cache.set(key, result);
  return result;
}

function landPathKm(a: Point, b: Point, direct: number): number | undefined {
  if (direct <= COAST_TOLERANCE_KM) return direct;

  // Measure longitude from `a`, so a leg across the date line needs no special case.
  const wrap = (lon: number) => ((((lon - a.lon + 180) % 360) + 360) % 360) - 180;
  const cell = Math.min(3, Math.max(1, direct / 120));
  const pad = Math.max(80, direct / 2);
  const midLat = (a.lat + b.lat) / 2;
  const kmPerLon = KM_PER_DEGREE * Math.max(0.05, Math.cos((midLat * Math.PI) / 180));
  const west = Math.min(0, wrap(b.lon)) * kmPerLon - pad;
  const south = Math.min(a.lat, b.lat) * KM_PER_DEGREE - pad;
  const cols = Math.ceil((Math.abs(wrap(b.lon)) * kmPerLon + 2 * pad) / cell);
  const rows = Math.ceil((Math.abs(a.lat - b.lat) * KM_PER_DEGREE + 2 * pad) / cell);
  const colOf = (lon: number) => Math.floor((wrap(lon) * kmPerLon - west) / cell);
  const rowOf = (lat: number) => Math.floor((lat * KM_PER_DEGREE - south) / cell);

  const open = new Uint8Array(cols * rows);
  const openAround = (col: number, row: number, radiusKm: number) => {
    const r = Math.round(radiusKm / cell);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const [x, y] = [col + dx, row + dy];
        if (dx * dx + dy * dy <= r * r && x >= 0 && x < cols && y >= 0 && y < rows) open[y * cols + x] = 1;
      }
    }
  };

  const land = drawLand(cols, rows, cell, west, south, kmPerLon, a.lon);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      if (!land[i]) continue;
      open[i] = 1;
      const onShore = !land[i - 1] || !land[i + 1] || !land[i - cols] || !land[i + cols];
      if (onShore) openAround(col, row, CLOSE_CHANNELS_KM);
    }
  }
  for (const [, from, to] of FIXED_LINKS) {
    const steps = Math.ceil((distanceKm(from, to) / cell) * 2);
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      openAround(colOf(from.lon + (to.lon - from.lon) * f), rowOf(from.lat + (to.lat - from.lat) * f), cell);
    }
  }
  for (const p of [a, b]) openAround(colOf(p.lon), rowOf(p.lat), COAST_TOLERANCE_KM);

  const limit = Math.max(direct * MAX_DETOUR, direct + MAX_EXTRA_KM) / cell;
  const steps = shortestPath(open, cols, rowOf(a.lat) * cols + colOf(a.lon), rowOf(b.lat) * cols + colOf(b.lon), limit);
  return steps === undefined ? undefined : steps * cell;
}

/** Fills in the land one grid row at a time, from where the row crosses each outline. */
function drawLand(cols: number, rows: number, cell: number, west: number, south: number, kmPerLon: number, originLon: number): Uint8Array {
  const land = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    const lat = (south + (row + 0.5) * cell) / KM_PER_DEGREE;
    for (const { ring, minLat, maxLat } of LAND) {
      if (lat < minLat || lat > maxLat) continue;
      const crossings: number[] = [];
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i]!;
        const [x2, y2] = ring[j]!;
        if (y1 > lat !== y2 > lat) crossings.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
      crossings.sort((p, q) => p - q);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        for (const turn of [-360, 0, 360]) {
          const toCol = (lon: number) => ((lon + turn - originLon) * kmPerLon - west) / cell - 0.5;
          const first = Math.max(0, Math.ceil(toCol(crossings[i]!)));
          const last = Math.min(cols - 1, Math.floor(toCol(crossings[i + 1]!)));
          if (first <= last) land.fill(1, row * cols + first, row * cols + last + 1);
        }
      }
    }
  }
  return land;
}

/** A* over open squares, moving in 8 directions. Returns the length in squares. */
function shortestPath(open: Uint8Array, cols: number, start: number, goal: number, limit: number): number | undefined {
  const goalCol = goal % cols;
  const goalRow = Math.floor(goal / cols);
  const estimate = (i: number) => {
    const dx = Math.abs((i % cols) - goalCol);
    const dy = Math.abs(Math.floor(i / cols) - goalRow);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const best = new Float32Array(open.length).fill(Infinity);
  const done = new Uint8Array(open.length);
  const heap = new MinHeap();
  best[start] = 0;
  heap.push(estimate(start), start);

  for (let i = heap.pop(); i !== undefined; i = heap.pop()) {
    if (i === goal) return best[i];
    if (done[i]) continue;
    done[i] = 1;
    const col = i % cols;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const n = i + dy * cols + dx;
        if ((!dx && !dy) || col + dx < 0 || col + dx >= cols || !open[n] || done[n]) continue;
        const length = best[i]! + (dx && dy ? Math.SQRT2 : 1);
        const total = length + estimate(n);
        if (length >= best[n]! || total > limit) continue;
        best[n] = length;
        heap.push(total, n);
      }
    }
  }
  return undefined;
}

class MinHeap {
  private readonly items: [priority: number, value: number][] = [];

  push(priority: number, value: number): void {
    const { items } = this;
    items.push([priority, value]);
    for (let i = items.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (items[parent]![0] <= items[i]![0]) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }

  pop(): number | undefined {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (!top || !last) return undefined;
    if (items.length) {
      items[0] = last;
      for (let i = 0; ; ) {
        let least = i;
        for (const child of [2 * i + 1, 2 * i + 2]) {
          if (child < items.length && items[child]![0] < items[least]![0]) least = child;
        }
        if (least === i) break;
        [items[least], items[i]] = [items[i]!, items[least]!];
        i = least;
      }
    }
    return top[1];
  }
}
