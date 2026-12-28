/** Sights that can be seen from a cruising airliner on a clear day. Coordinates are rounded to about a kilometre. */
import type { Spot } from './sky.ts';

export interface Landmark extends Spot {
  name: string;
  /** Seen from this far to the side. High mountains stand out from much further than a coast or a city. */
  km: number;
  /** Lights up, so it shows at night too. */
  lights?: true;
}

const [HIGH, WIDE, NEAR] = [160, 90, 50];
const row = (name: string, lat: number, lon: number, km: number, lights?: true): Landmark => ({ name, lat, lon, km, ...(lights ? { lights } : {}) });

export const LANDMARKS: Landmark[] = [
  // Europe and the Mediterranean
  row('Mont Blanc and the Alps', 45.83, 6.86, HIGH), row('the Matterhorn', 45.98, 7.66, HIGH), row('the Austrian Alps', 47.07, 12.69, HIGH), row('the Pyrenees', 42.63, 0.66, HIGH),
  row('Mount Etna', 37.75, 14.99, HIGH), row('Vesuvius and the Bay of Naples', 40.82, 14.43, WIDE), row('Mount Olympus', 40.08, 22.35, WIDE), row('Santorini', 36.4, 25.46, NEAR),
  row('the Strait of Gibraltar', 35.97, -5.6, WIDE), row('the White Cliffs of Dover', 51.13, 1.34, NEAR), row('the Bosphorus', 41.12, 29.07, WIDE, true), row('the Norwegian fjords', 61.2, 6.8, WIDE),
  row('the glaciers of Iceland', 64.4, -16.8, HIGH), row('the Scottish Highlands', 56.8, -5, WIDE), row('Teide on Tenerife', 28.27, -16.64, HIGH),
  // Africa and the Middle East
  row('the Pyramids and the Nile', 29.98, 31.13, NEAR), row('the Suez Canal', 30.5, 32.34, WIDE), row('the Dead Sea', 31.5, 35.5, WIDE), row('Mount Ararat', 39.7, 44.3, HIGH),
  row('Mount Elbrus and the Caucasus', 43.35, 42.44, HIGH), row('Damavand', 35.95, 52.11, HIGH), row('Dubai and the Palm', 25.11, 55.14, WIDE, true), row('Kilimanjaro', -3.07, 37.35, HIGH),
  row('Mount Kenya', -0.15, 37.31, HIGH), row('Victoria Falls', -17.92, 25.86, NEAR), row('the Okavango Delta', -19.3, 22.9, WIDE), row('Table Mountain', -33.96, 18.41, WIDE),
  row('the Namib dunes', -24.7, 15.4, WIDE), row('the Atlas Mountains', 31.06, -7.92, HIGH),
  // Asia and the Pacific
  row('Everest and the Himalaya', 27.99, 86.93, HIGH), row('Annapurna and the Himalaya', 28.6, 83.82, HIGH), row('Nanga Parbat', 35.24, 74.59, HIGH), row('K2 and the Karakoram', 35.88, 76.51, HIGH),
  row('the Tian Shan', 42.21, 80.18, HIGH), row('Lake Baikal', 53.5, 108, WIDE), row('Mount Fuji', 35.36, 138.73, HIGH), row('Hong Kong harbour', 22.29, 114.17, NEAR, true),
  row('Adam’s Bridge', 9.1, 79.5, WIDE), row('the Maldives atolls', 4.2, 73.5, WIDE), row('Rinjani on Lombok', -8.41, 116.46, WIDE), row('the volcanoes of Java', -7.94, 112.95, WIDE),
  row('Uluru', -25.34, 131.04, NEAR), row('the Great Barrier Reef', -18.29, 147.7, WIDE), row('Aoraki / Mount Cook', -43.6, 170.14, HIGH), row('Mauna Kea on Hawaii', 19.82, -155.47, HIGH),
  // The Americas
  row('Denali', 63.07, -151, HIGH), row('the Canadian Rockies', 51.5, -116.2, HIGH), row('Mount Rainier', 46.85, -121.76, HIGH), row('Mount Shasta', 41.41, -122.19, HIGH),
  row('Crater Lake', 42.94, -122.1, WIDE), row('Yosemite', 37.75, -119.59, WIDE), row('the Golden Gate', 37.82, -122.48, NEAR, true), row('the Grand Canyon', 36.1, -112.1, WIDE),
  row('Monument Valley', 36.98, -110.1, NEAR), row('the Great Salt Lake', 41.1, -112.5, WIDE), row('Niagara Falls', 43.08, -79.07, NEAR), row('Manhattan', 40.78, -73.97, NEAR, true),
  row('the south tip of Greenland', 60, -44, HIGH), row('Popocatépetl', 19.02, -98.62, HIGH), row('Cotopaxi', -0.68, -78.44, HIGH), row('the Meeting of Waters at Manaus', -3.13, -59.9, NEAR),
  row('Iguazu Falls', -25.69, -54.44, NEAR), row('Aconcagua and the Andes', -32.65, -70.01, HIGH), row('Patagonia’s ice fields', -49.5, -73.3, HIGH),
];
