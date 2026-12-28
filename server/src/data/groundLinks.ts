import type { Point } from '../util/geo.ts';

export type FixedLink = [name: string, from: Point, to: Point];

/**
 * Bridges and tunnels over water that is too wide for the general rule in
 * roads.ts to close by itself. Each is a line from land to land. Add a row to
 * open a new crossing.
 */
export const FIXED_LINKS: FixedLink[] = [
  ['Channel Tunnel', { lat: 51.1, lon: 1.12 }, { lat: 50.92, lon: 1.81 }],
  ['Oresund Bridge', { lat: 55.63, lon: 12.55 }, { lat: 55.57, lon: 13.03 }],
  ['Great Belt Bridge', { lat: 55.35, lon: 11.2 }, { lat: 55.31, lon: 10.8 }],
  ['Little Belt Bridge', { lat: 55.48, lon: 9.95 }, { lat: 55.52, lon: 9.6 }],
  ['Kanmon Tunnel', { lat: 34.05, lon: 131.0 }, { lat: 33.8, lon: 130.88 }],
  ['Seto Ohashi Bridge', { lat: 34.5, lon: 133.8 }, { lat: 34.28, lon: 133.85 }],
  ['Seikan Tunnel', { lat: 41.1, lon: 140.4 }, { lat: 41.65, lon: 140.4 }],
  ['Tokyo Bay Aqua-Line', { lat: 35.53, lon: 139.78 }, { lat: 35.43, lon: 139.93 }],
  ['Penang Bridge', { lat: 5.36, lon: 100.29 }, { lat: 5.36, lon: 100.42 }],
  ['King Fahd Causeway', { lat: 26.2, lon: 50.18 }, { lat: 26.17, lon: 50.48 }],
  ['Hong Kong-Zhuhai-Macau Bridge', { lat: 22.3, lon: 114.0 }, { lat: 22.24, lon: 113.5 }],
  ['Confederation Bridge', { lat: 46.15, lon: -63.85 }, { lat: 46.26, lon: -63.65 }],
  ['Chesapeake Bay Bridge-Tunnel', { lat: 36.91, lon: -76.12 }, { lat: 37.15, lon: -75.95 }],
  ['Overseas Highway', { lat: 25.2, lon: -80.45 }, { lat: 24.72, lon: -81.1 }],
  ['Overseas Highway, west', { lat: 24.72, lon: -81.1 }, { lat: 24.56, lon: -81.8 }],
  ['San Francisco-Oakland Bay Bridge', { lat: 37.79, lon: -122.39 }, { lat: 37.82, lon: -122.29 }],
];
