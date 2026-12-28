import { describe, expect, it } from 'vitest';
import { roadDistanceKm } from '../src/data/roads.ts';

type P = [lat: number, lon: number];
const road = (a: P, b: P) => roadDistanceKm({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });

describe('road distance', () => {
  it.each<[string, P, P, number, number]>([
    ['New York to Washington', [40.7484, -73.9857], [38.8977, -77.0365], 340, 420],
    ['London to Paris, by the Channel Tunnel', [51.5, -0.13], [48.86, 2.35], 420, 500],
    ['Copenhagen to Hamburg, by the Danish bridges', [55.68, 12.57], [53.55, 10], 330, 560],
    ['Naples to Sorrento, around the bay', [40.85, 14.27], [40.626, 14.376], 28, 60],
  ])('%s', (_name, a, b, min, max) => {
    expect(road(a, b)).toBeGreaterThan(min);
    expect(road(a, b)).toBeLessThan(max);
  });

  it.each<[string, P, P]>([
    ['Honolulu to Maui', [21.28, -157.83], [20.88, -156.47]],
    ['Dublin to Liverpool', [53.35, -6.26], [53.4, -2.98]],
    ['Tangier to Tarifa', [35.77, -5.8], [36.01, -5.6]],
    ['Helsinki to Tallinn', [60.17, 24.94], [59.44, 24.75]],
  ])('has no road across the sea: %s', (_name, a, b) => {
    expect(road(a, b)).toBeUndefined();
  });
});
