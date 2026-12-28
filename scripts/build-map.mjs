// Rebuilds web/src/land.json, the coastline behind the route map, from Natural Earth's 1:50m land (public domain).
// Each ring is a flat list of longitude and latitude in hundredths of a degree. Small islands and small bends are left out.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const [BEND, SMALLEST] = [0.12, 0.12]; // Degrees, and square degrees.
const land = createRequire(import.meta.url)('world-atlas/land-50m.json');

const area = (ring) => Math.abs(ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0) / 2);

/** Douglas-Peucker: keeps the points that change the shape. */
function simplify(points) {
  const [[ax, ay], [bx, by]] = [points[0], points.at(-1)];
  const length = Math.hypot(bx - ax, by - ay);
  let [far, at] = [0, 0];
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const off = length ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length : Math.hypot(x - ax, y - ay);
    if (off > far) [far, at] = [off, i];
  }
  return far > BEND ? [...simplify(points.slice(0, at + 1)).slice(0, -1), ...simplify(points.slice(at))] : [points[0], points.at(-1)];
}

/** Lets longitudes run on past 180, so land across the date line is one shape and not a streak over the whole map. */
const unroll = (ring) => {
  let last = ring[0][0];
  return ring.map(([lon, lat]) => [last = lon + 360 * Math.round((last - lon) / 360), lat]);
};

const shapes = feature(land, land.objects.land).features.flatMap(({ geometry: g }) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates));
const rings = shapes.flat()
  .map(unroll).filter((ring) => area(ring) > SMALLEST && ring.some(([, lat]) => lat > -60))
  .map(simplify).filter((ring) => ring.length > 3)
  .map((ring) => ring.flatMap(([lon, lat]) => [Math.round(lon * 100), Math.round(lat * 100)]));
const json = JSON.stringify(rings);
writeFileSync(new URL('../web/src/land.json', import.meta.url), json);
console.log(`land.json: ${rings.length} shapes, ${(json.length / 1024).toFixed(0)} KB`);
