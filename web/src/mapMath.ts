/** What the maps share: the coastline, the way over the globe, and a scale that fits. */
import { useEffect, useState } from 'react';
import { stopCodes, type AirportSpots } from '../../shared/flightPath.ts';
import type { Segment } from '../../shared/types.ts';
import { getAirports } from './api.ts';
import coastline from './land.json?url';

export type Spot = [lon: number, lat: number];
export const RAD = Math.PI / 180;

/** The shortest way over the globe. Longitudes run on past 180, so a Pacific crossing stays in one piece. */
export function greatCircle([lon1, lat1]: Spot, [lon2, lat2]: Spot): Spot[] {
  const vector = (lon: number, lat: number) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)] as const;
  const [a, b] = [vector(lon1, lat1), vector(lon2, lat2)];
  const angle = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  if (angle < 1e-6) return [[lon1, lat1], [lon1, lat1]];
  const steps = Math.max(2, Math.ceil(angle / RAD / 2));
  let last = lon1;
  return Array.from({ length: steps + 1 }, (_, i): Spot => {
    const [p, q] = [Math.sin((1 - i / steps) * angle) / Math.sin(angle), Math.sin((i / steps) * angle) / Math.sin(angle)];
    const [x, y, z] = [p * a[0] + q * b[0], p * a[1] + q * b[1], p * a[2] + q * b[2]];
    const lon = Math.atan2(y, x) / RAD;
    last = lon + 360 * Math.round((last - lon) / 360);
    return [last, Math.asin(Math.min(1, Math.max(-1, z))) / RAD];
  });
}

let loading: Promise<number[][]> | undefined;
/** The coast, fetched once. Maps still show their routes without it. */
export function useLand(): number[][] {
  const [land, setLand] = useState<number[][]>([]);
  useEffect(() => {
    let stopped = false;
    loading ??= fetch(coastline).then((r) => r.json() as Promise<number[][]>);
    loading.then((rings) => { if (!stopped) setLand(rings); }, () => { loading = undefined; });
    return () => { stopped = true; };
  }, []);
  return land;
}

const asked = new Map<string, Promise<AirportSpots>>();
/** Where the traveller changes planes. Empty until it is known. */
export function useAirports(segments: Segment[]): AirportSpots {
  const codes = stopCodes(segments).join(',');
  const [airports, setAirports] = useState<AirportSpots>({});
  useEffect(() => {
    if (!codes) return;
    let stopped = false;
    if (!asked.has(codes)) asked.set(codes, getAirports(codes.split(',')));
    asked.get(codes)!.then((found) => { if (!stopped) setAirports(found); }, () => { asked.delete(codes); });
    return () => { stopped = true; };
  }, [codes]);
  return airports;
}

export interface Fitted {
  width: number;
  height: number;
  xy: (spot: Spot) => [number, number];
}

/** Scales a map so that every point is inside the padding. Longitudes are taken as they come, so a line over 180 stays whole. */
export function fitMap(points: Spot[], width: number, height: number, pad: { top: number; right: number; bottom: number; left: number }, leastDegrees = 3): Fitted {
  const [lons, lats] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const squeeze = Math.max(0.2, Math.cos(((south + north) / 2) * RAD));
  const [roomX, roomY] = [width - pad.left - pad.right, height - pad.top - pad.bottom];
  const scale = Math.min(roomX / Math.max(leastDegrees, (east - west) * squeeze), roomY / Math.max(leastDegrees, north - south));
  const [midX, midY] = [pad.left + roomX / 2, pad.top + roomY / 2];
  return { width, height, xy: ([lon, lat]) => [midX + (lon - (west + east) / 2) * squeeze * scale, midY - (lat - (south + north) / 2) * scale] };
}

/** The outlines of land in view, in map points. */
export function landInView(land: number[][], { width, height, xy }: Fitted): [number, number][][] {
  return [-360, 0, 360].flatMap((turn) => land.flatMap((ring) => {
    const points: [number, number][] = [];
    for (let i = 0; i < ring.length; i += 2) points.push(xy([ring[i]! / 100 + turn, ring[i + 1]! / 100]));
    const seen = points.some(([x]) => x > 0) && points.some(([x]) => x < width) && points.some(([, y]) => y > 0) && points.some(([, y]) => y < height);
    return seen ? [points] : [];
  }));
}
