// Rebuilds server/src/data/timetable-*.json: the flights that really operated on each route, with
// their usual departure times and days, worked out from aircraft tracks.
//
// Source: MrAirspace/aircraft-flight-schedules (ODbL), extracted from ADSB.lol transponder data.
// Each quarter is a download of about 1 GB, so this is separate from data:build. Run that first.
//
//   npm install --no-save @duckdb/node-api
//   node scripts/build-timetable.mjs <folder holding the .parquet files>
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import tzlookup from '@photostructure/tz-lookup';

const SEASONS = [
  { name: 'winter', file: '2026_Q1_detailed_github.parquet', from: '2026-01-01', until: '2026-03-29' },
  { name: 'summer', file: '2026_Q3_detailed_github.parquet', from: '2026-07-01', until: '2026-10-01' },
];
/** Tracks run from take-off to landing. Airlines publish the time the aircraft leaves and reaches the gate. */
const TAXI_OUT_MIN = 12;
const TAXI_IN_MIN = 8;
const MIN_FLIGHTS = 6;
const MIN_FLIGHTS_PER_WEEKDAY = 3;
/** Take-offs of one flight number further apart than this over the season mean its time changed or it is irregular. */
const MAX_SPREAD_MIN = 90;
/** Two callsigns of one airline this close together are taken to be the same flight. */
const SAME_FLIGHT_MIN = 15;

/** Subsidiaries and partners that fly under another airline's name. With several, the route decides which. */
const FLIES_FOR = {
  TAM: ['LA'], LPE: ['LA'], ARE: ['LA'], EJU: ['U2'], EZS: ['U2'], ANE: ['IB'], IBS: ['IB'], CFE: ['BA'], EFW: ['BA'], KLC: ['KL'], HOP: ['AF'],
  CLH: ['LH'], OAW: ['LX'], EAI: ['EI'], ROU: ['AC'], JZA: ['AC'], WEN: ['WS'], SLI: ['AM'], GAP: ['PR'], JES: ['JA'], JEC: ['JA'], QXE: ['AS'],
  PTR: ['PD'], ENY: ['AA'], JIA: ['AA'], PDT: ['AA'], EDV: ['DL'], GJS: ['UA'], UCA: ['UA'], ASH: ['UA'],
  SKW: ['UA', 'DL', 'AA', 'AS'], RPA: ['UA', 'DL', 'AA'],
};
/** Passenger airlines that the route list leaves out. Their routes are added from the tracks. */
const MISSING = { AKJ: ['QP', 'Akasa Air'], SJV: ['IU', 'Super Air Jet'], ISR: ['6H', 'Israir'], SEH: ['GQ', 'Sky Express'] };
const MIN_FLIGHTS_FOR_NEW_ROUTE = 20;

/** Airliners by their ICAO type code, under the names airlines use. Other types are left out. */
const AIRCRAFT = {
  A19N: 'Airbus A319neo', A20N: 'Airbus A320neo', A21N: 'Airbus A321neo', A306: 'Airbus A300-600', A310: 'Airbus A310',
  A318: 'Airbus A318', A319: 'Airbus A319', A320: 'Airbus A320', A321: 'Airbus A321', A332: 'Airbus A330-200', A333: 'Airbus A330-300',
  A338: 'Airbus A330-800neo', A339: 'Airbus A330-900neo', A342: 'Airbus A340-200', A343: 'Airbus A340-300', A345: 'Airbus A340-500',
  A346: 'Airbus A340-600', A359: 'Airbus A350-900', A35K: 'Airbus A350-1000', A388: 'Airbus A380-800', BCS1: 'Airbus A220-100',
  BCS3: 'Airbus A220-300', AJ27: 'COMAC C909 (ARJ21)', C919: 'COMAC C919', AN24: 'Antonov An-24', A148: 'Antonov An-148',
  AT43: 'ATR 42-300', AT45: 'ATR 42-500', AT46: 'ATR 42-600', AT72: 'ATR 72-200', AT75: 'ATR 72-500', AT76: 'ATR 72-600',
  B190: 'Beechcraft 1900', B461: 'BAe 146-100', B462: 'BAe 146-200', B463: 'BAe 146-300', RJ85: 'Avro RJ85', RJ1H: 'Avro RJ100',
  B712: 'Boeing 717', B732: 'Boeing 737-200', B733: 'Boeing 737-300', B734: 'Boeing 737-400', B735: 'Boeing 737-500',
  B736: 'Boeing 737-600', B737: 'Boeing 737-700', B738: 'Boeing 737-800', B739: 'Boeing 737-900', B37M: 'Boeing 737 MAX 7',
  B38M: 'Boeing 737 MAX 8', B39M: 'Boeing 737 MAX 9', B744: 'Boeing 747-400', B748: 'Boeing 747-8', B752: 'Boeing 757-200',
  B753: 'Boeing 757-300', B762: 'Boeing 767-200', B763: 'Boeing 767-300', B764: 'Boeing 767-400ER', B772: 'Boeing 777-200',
  B77L: 'Boeing 777-200LR', B773: 'Boeing 777-300', B77W: 'Boeing 777-300ER', B788: 'Boeing 787-8', B789: 'Boeing 787-9',
  B78X: 'Boeing 787-10', C208: 'Cessna 208 Caravan', C402: 'Cessna 402', C408: 'Cessna 408 SkyCourier', CRJ1: 'Bombardier CRJ100',
  CRJ2: 'Bombardier CRJ200', CRJ7: 'Bombardier CRJ700', CRJ9: 'Bombardier CRJ900', CRJX: 'Bombardier CRJ1000',
  DH8A: 'Dash 8-100', DH8B: 'Dash 8-200', DH8C: 'Dash 8-300', DH8D: 'Dash 8-400', DHC6: 'DHC-6 Twin Otter', D328: 'Dornier 328',
  E120: 'Embraer EMB 120', E135: 'Embraer ERJ-135', E145: 'Embraer ERJ-145', E45X: 'Embraer ERJ-145XR', E170: 'Embraer E170',
  E75L: 'Embraer E175', E75S: 'Embraer E175', E190: 'Embraer E190', E195: 'Embraer E195', E290: 'Embraer E190-E2', E295: 'Embraer E195-E2',
  F50: 'Fokker 50', F70: 'Fokker 70', F100: 'Fokker 100', J328: 'Dornier 328JET', JS41: 'Jetstream 41', MD82: 'McDonnell Douglas MD-82',
  MD83: 'McDonnell Douglas MD-83', P212: 'Tecnam P2012 Traveller', SB20: 'Saab 2000', SF34: 'Saab 340', SU95: 'Sukhoi Superjet 100', SW4: 'Fairchild Metro',
};
/** One type is "usual" with this share of a flight's days. Otherwise the top two are named if together they reach the second figure. */
const USUAL_SHARE = 0.7;
const EITHER_SHARE = 0.85;
/** Factory freighters and conversions, such as "777 FBT", "A300 F4-622R" and "767 381ERBCF". */
const FREIGHTER = "777[ -]?F|A300 F4|[0-9A-Z](F|P2F\\))(/W)?$";

const folder = resolve(process.argv[2] ?? '.');
const data = (name) => new URL(`../server/src/data/${name}`, import.meta.url);
const { airlines, airlineCodes, routes } = JSON.parse(readFileSync(data('routes.json'), 'utf8'));
for (const [code, name] of Object.values(MISSING)) if (!(code in airlineCodes)) airlineCodes[code] = airlines.push(name) - 1;
const airports = JSON.parse(readFileSync(data('airports.json'), 'utf8'));
const text = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.text();
};

const aircraftNames = [];
const aircraftIndex = (name) => (aircraftNames.includes(name) ? aircraftNames.indexOf(name) : aircraftNames.push(name) - 1);
/** The type or two that usually flies, as indexes into aircraftNames. Empty when it varies more than that. */
function usualAircraft(types) {
  const counts = new Map();
  for (const type of types) {
    const name = AIRCRAFT[type] ?? type;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
  const usual = !first ? [] : first[1] >= types.length * USUAL_SHARE ? [first] : first[1] + second[1] >= types.length * EITHER_SHARE ? [first, second] : [];
  const names = usual.map(([name]) => name);
  return names.every((name) => Object.values(AIRCRAFT).includes(name)) ? names.map(aircraftIndex) : [];
}

const db = await (await DuckDBInstance.create(':memory:')).connect();
const rows = async (sql) => (await db.runAndReadAll(sql)).getRowObjectsJson();
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const table = async (name, columns, values) => {
  await db.run(`CREATE TABLE ${name} (${columns})`);
  for (let i = 0; i < values.length; i += 2000) await db.run(`INSERT INTO ${name} VALUES ${values.slice(i, i + 2000).join(',')}`);
};

// Tracks use four-letter airport codes and three-letter airline codes.
const airportCsv = await text('https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv');
const icaoOf = new Map();
for (const line of airportCsv.split('\n').slice(1)) {
  const cells = [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) => m[2] ?? m[1]);
  const [ident, icao, iata] = [cells[1], cells[12], cells[13]];
  if (iata) icaoOf.set(iata, icao || ident);
}
await table('airport', 'icao VARCHAR, iata VARCHAR, zone VARCHAR',
  airports.filter(([code]) => icaoOf.has(code)).map(([code, , , , lat, lon]) => `(${[icaoOf.get(code), code, tzlookup(lat, lon)].map(quote)})`));

const airlineCsv = await text('https://raw.githubusercontent.com/vradarserver/standing-data/main/airlines/schema-01/airlines.csv');
const airlineRows = airlineCsv.split('\n').slice(1).map((line) => line.trim().split(',')).filter((c) => c[2] && c[3] in airlineCodes);
const idsOf = new Map(airlineRows.map((c) => [c[2], [airlineCodes[c[3]]]]));
for (const [icao, codes] of Object.entries(FLIES_FOR)) idsOf.set(icao, codes.map((c) => airlineCodes[c]).filter((id) => id !== undefined));
for (const [icao, [code]] of Object.entries(MISSING)) idsOf.set(icao, [airlineCodes[code]]);
await table('airline', 'icao VARCHAR', [...idsOf.keys()].map((icao) => `(${quote(icao)})`));

for (const season of SEASONS) {
  const found = await rows(`
    WITH track AS (
      SELECT Airline, Callsign, AC_Type, AC_Type_Detailed,
        try_cast(Track_Origin_DateTime_UTC AS TIMESTAMP) AS off_utc,
        try_cast(Track_Destination_DateTime_UTC AS TIMESTAMP) AS on_utc,
        Track_Origin_FL_Ft = 'ground' OR coalesce(try_cast(Track_Origin_FL_Ft AS DOUBLE), 99999) < 4000 AS off_seen,
        Track_Destination_FL_Ft = 'ground' OR coalesce(try_cast(Track_Destination_FL_Ft AS DOUBLE), 99999) < 4000 AS on_seen,
        regexp_extract_all(Track_Origin_ApplicableAirports, '[A-Z0-9]{4}') AS origins,
        regexp_extract_all(Track_Destination_ApplicableAirports, '[A-Z0-9]{4}') AS destinations,
        split_part(Route_Validation_Based_on_Callsign, '-', 1) AS known_from,
        split_part(Route_Validation_Based_on_Callsign, '-', -1) AS known_to
      FROM ${quote(join(folder, season.file))}
      WHERE Track_Origin_DateTime_UTC >= '${season.from}' AND Track_Origin_DateTime_UTC < '${season.until}'
    ), flown AS (
      -- Where receivers are sparse several airports are possible, so the route on file for the callsign decides.
      SELECT *,
        CASE WHEN list_contains(origins, known_from) THEN known_from WHEN len(origins) = 1 THEN origins[1] END AS from_icao,
        CASE WHEN list_contains(destinations, known_to) THEN known_to WHEN len(destinations) = 1 THEN destinations[1] END AS to_icao
      FROM track WHERE off_seen
    ), local AS (
      SELECT f.Airline, f.Callsign, f.AC_Type, regexp_matches(f.AC_Type_Detailed, ${quote(FREIGHTER)}) AS cargo, a.iata AS "from", z.iata AS "to",
        timezone(a.zone, timezone('UTC', f.off_utc)) AS off_local,
        CASE WHEN on_seen THEN date_diff('minute', off_utc, on_utc) END AS air_min
      FROM flown f JOIN airline l ON l.icao = f.Airline
        JOIN airport a ON a.icao = f.from_icao JOIN airport z ON z.icao = f.to_icao
      WHERE a.iata <> z.iata
    ), clock AS (
      SELECT *, hour(off_local) * 60 + minute(off_local) AS off_min FROM local
    ), anchored AS (
      -- Late flights slip past midnight. Measure every take-off from the flight's most common hour.
      SELECT *, mode(off_min // 60) OVER (PARTITION BY Airline, Callsign, "from", "to") * 60 + 30 AS anchor FROM clock
    ), shifted AS (
      SELECT *, anchor + ((off_min - anchor + 720 + 1440) % 1440) - 720 AS m FROM anchored
    )
    SELECT Airline AS airline, Callsign AS callsign, "from", "to", count(*) AS flights,
      quantile_cont(m, 0.3) AS off, quantile_cont(m, 0.75) - quantile_cont(m, 0.15) AS spread, median(air_min) AS air,
      list(isodow(off_local - to_minutes(CAST(m - off_min AS INTEGER)))) AS days,
      list(AC_Type) FILTER (AC_Type IS NOT NULL AND AC_Type NOT IN ('', '-')) AS types,
      avg(CAST(coalesce(cargo, false) AS INTEGER)) AS cargo
    FROM shifted GROUP BY ALL HAVING count(*) >= ${MIN_FLIGHTS}`);

  const byRoute = new Map();
  for (const f of found) {
    if (Number(f.spread) > MAX_SPREAD_MIN || Number(f.cargo) > 0.5) continue;
    const ids = idsOf.get(f.airline);
    if (f.airline in MISSING && f.air !== null && Number(f.flights) >= MIN_FLIGHTS_FOR_NEW_ROUTE) {
      const known = ((routes[f.from] ??= {})[f.to] ??= [Math.round(Number(f.air)) + TAXI_OUT_MIN + TAXI_IN_MIN, []]);
      if (!known[1].includes(ids[0])) known[1].push(ids[0]);
    }
    const route = routes[f.from]?.[f.to];
    // The route list says who sells tickets here, which leaves out cargo, charter and private flights.
    const sellers = ids.filter((id) => route?.[1].includes(id));
    if (sellers.length !== 1) continue;
    const counts = Array(7).fill(0);
    for (const day of f.days) counts[Number(day) - 1]++;
    const leaves = Math.round((Number(f.off) - TAXI_OUT_MIN) / 5) * 5;
    const departs = (leaves + 1440) % 1440;
    // A gate time just before midnight belongs to the day before the take-off.
    const shift = Math.floor(leaves / 1440);
    const days = counts.reduce((mask, n, i) => (n >= MIN_FLIGHTS_PER_WEEKDAY ? mask | (1 << ((i + shift + 7) % 7)) : mask), 0);
    if (!days) continue;
    const air = f.air === null ? 0 : Number(f.air);
    // Tracks with gaps give impossible flight times. The published one is used instead.
    const block = air > route[0] * 0.6 && air < route[0] * 1.5 ? Math.round((air + TAXI_OUT_MIN + TAXI_IN_MIN) / 5) * 5 : route[0];
    // A callsign that is only digits after the airline code is nearly always the flight number.
    const number = /^[A-Z]{3}0*(\d{1,4})$/.exec(f.callsign)?.[1] ?? '';
    const key = `${f.from} ${f.to}`;
    const list = byRoute.get(key) ?? byRoute.set(key, []).get(key);
    list.push({ id: sellers[0], number, departs, block, days, flights: Number(f.flights), types: f.types ?? [] });
  }

  const timetable = {};
  let total = 0;
  for (const [key, list] of byRoute) {
    const kept = [];
    for (const f of list.sort((a, b) => Number(Boolean(b.number)) - Number(Boolean(a.number)) || b.flights - a.flights)) {
      const same = kept.find((k) => k.id === f.id && Math.abs(k.departs - f.departs) <= SAME_FLIGHT_MIN);
      if (same) {
        same.days |= f.days;
        same.types = same.types.concat(f.types);
      } else kept.push(f);
    }
    const [from, to] = key.split(' ');
    // Airline, flight number, departure in minutes after local midnight, minutes gate to gate, days (bit 0 is Monday), usual aircraft.
    (timetable[from] ??= {})[to] = kept.sort((a, b) => a.departs - b.departs).map((f) => [f.id, f.number, f.departs, f.block, f.days, usualAircraft(f.types)]);
    total += kept.length;
  }
  const json = JSON.stringify(timetable);
  writeFileSync(data(`timetable-${season.name}.json`), json);
  console.log(`${season.name}: ${total} flights on ${byRoute.size} routes, ${(json.length / 1e6).toFixed(1)} MB`);
}
writeFileSync(data('aircraft.json'), JSON.stringify(aircraftNames));
writeFileSync(data('routes.json'), JSON.stringify({ airlines, airlineCodes, routes }));
