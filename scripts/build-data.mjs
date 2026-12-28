// Rebuilds the bundled reference data in server/src/data from these sources:
//   routes.json    Jonty/airline-route-data: which airlines fly between which airports, and the flight time
//   airports.json  OurAirports: airports with an IATA code, scheduled service and at least one route above
//   cities.json    Natural Earth populated places: used as a proxy for transit and cab coverage
//   land.json      Natural Earth 1:50m land outlines: used to detect water between two points
// The outputs are committed, so you only need this to refresh them.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const out = (name, data) => {
  const json = JSON.stringify(data);
  writeFileSync(new URL(`../server/src/data/${name}`, import.meta.url), json);
  console.log(`${name}: ${data.length} records, ${(json.length / 1024).toFixed(0)} KB`);
};
const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res;
};
const round = (n, digits) => Number(Number(n).toFixed(digits));

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

// Codes the route source maps to a wrong, renamed or closed airline. null drops the airline.
const AIRLINE_FIXES = {
  G5: 'China Express Airlines', MY: 'MASwings', SK: 'SAS', JL: 'Japan Airlines', AV: 'Avianca', TW: "T'way Air", BT: 'airBaltic',
  '4U': null, G8: null, MI: null, WE: null, ST: null, BV: null, UH: null, KK: null, KV: null, RX: null, XF: null,
  '5E': null, HR: null, V9: null, '9G': null, NV: null, BH: null,
};
const routeSource = await (await get('https://raw.githubusercontent.com/Jonty/airline-route-data/main/airline_routes.json')).json();
const airlines = [];
const airlineIndex = (name) => (airlines.includes(name) ? airlines.indexOf(name) : airlines.push(name) - 1);
/** Two-letter airline code to its place in `airlines`. */
const airlineCodes = {};
const routes = {};
for (const [from, { routes: list }] of Object.entries(routeSource)) {
  for (const { iata: to, min, carriers } of list) {
    const names = carriers
      .map((c) => ({ code: c.iata, name: c.iata in AIRLINE_FIXES ? AIRLINE_FIXES[c.iata] : c.name }))
      .filter((c) => c.name)
      .map((c) => { airlineCodes[c.code] = airlineIndex(c.name); return c.name; });
    if (names.length && min > 0 && routeSource[to]) (routes[from] ??= {})[to] = [min, names.map(airlineIndex)];
  }
}
writeFileSync(new URL('../server/src/data/routes.json', import.meta.url), JSON.stringify({ airlines, airlineCodes, routes }));
console.log(`routes.json: ${airlines.length} airlines from ${Object.keys(routes).length} airports`);

const airports = parseCsv(await (await get('https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv')).text());
out('airports.json', airports
  .filter((a) => a.iata_code?.length === 3 && a.scheduled_service === 'yes' && routes[a.iata_code] && ['large_airport', 'medium_airport', 'small_airport'].includes(a.type))
  .map((a) => [a.iata_code, a.name, a.municipality, a.iso_country, round(a.latitude_deg, 4), round(a.longitude_deg, 4), a.type[0]]));

const places = await (await get('https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson')).json();
out('cities.json', places.features.map(({ properties: p, geometry: g }) =>
  [p.name, p.iso_a2, round(g.coordinates[1], 3), round(g.coordinates[0], 3), Math.max(0, p.pop_max)]));

const topo = require('world-atlas/land-50m.json');
const land = feature(topo, topo.objects.land);
const polygons = land.features.flatMap((f) => f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates);
out('land.json', polygons.map((rings) => rings[0].map(([lon, lat]) => [round(lon, 3), round(lat, 3)])));
