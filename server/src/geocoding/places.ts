/**
 * Cities, towns and airports, searched on this machine. They answer the first
 * keystrokes at once, work offline, and spare the public address servers.
 */
import type { GeocodeResult } from '../../../shared/types.ts';
import { AIRPORTS, PLACES } from '../data/world.ts';
import { distanceKm } from '../util/geo.ts';

interface Entry { name: string; area: string; weight: number; city?: string; code?: string; result: GeocodeResult }

/**
 * Other names for the cities in the list, as country, listed name, then the
 * names people type. Islands and regions stand for the town by their airport.
 */
export const OTHER_NAMES: [countryCode: string, listed: string, ...typed: string[]][] = [
  ['IN', 'bengaluru', 'bangalore'], ['IN', 'mumbai', 'bombay'], ['IN', 'chennai', 'madras'], ['IN', 'kolkata', 'calcutta'], ['IN', 'gurgaon', 'gurugram'],
  ['IN', 'mysore', 'mysuru'], ['IN', 'thiruvananthapuram', 'trivandrum'], ['IN', 'cochin', 'kochi', 'ernakulam'], ['IN', 'vadodara', 'baroda'],
  ['IN', 'puducherry', 'pondicherry'], ['IN', 'tiruchirappalli', 'trichy'], ['IN', 'visakhapatnam', 'vizag'], ['IN', 'kozhikode', 'calicut'],
  ['IN', 'mangalore', 'mangaluru'], ['IN', 'shimla', 'simla'], ['IN', 'varanasi', 'benares', 'banaras'], ['IN', 'allahabad', 'prayagraj'], ['IN', 'panaji', 'goa'],
  ['US', 'new york city', 'nyc', 'new york'], ['US', 'san francisco', 'sf'], ['US', 'los angeles', 'la'], ['US', 'washington d c', 'washington dc', 'washington', 'dc'],
  ['US', 'philadelphia', 'philly'], ['US', 'las vegas', 'vegas'], ['US', 'st louis', 'saint louis'], ['US', 'kahului', 'maui'], ['US', 'honolulu', 'oahu', 'hawaii'], ['US', 'lihue', 'kauai'],
  ['CN', 'beijing', 'peking'], ['CN', 'guangzhou', 'canton'], ['VN', 'ho chi minh city', 'saigon', 'hcmc'], ['VN', 'da nang', 'danang'], ['MM', 'yangon', 'rangoon'],
  ['KR', 'busan', 'pusan'], ['KR', 'jeju city', 'jeju'], ['ID', 'denpasar', 'bali'], ['ID', 'yogyakarta', 'jogjakarta'], ['MY', 'george town', 'penang'], ['MY', 'malacca', 'melaka'],
  ['KZ', 'nur sultan', 'astana'], ['UA', 'kyiv', 'kiev'], ['PA', 'panama', 'panama city'], ['PE', 'cusco', 'cuzco'], ['MA', 'fes', 'fez'], ['MA', 'marrakesh', 'marrakech'],
  ['BE', 'brugge', 'bruges'], ['BE', 'gent', 'ghent'], ['BE', 'antwerpen', 'antwerp'], ['DE', 'koln', 'cologne'], ['DE', 'nurnberg', 'nuremberg'], ['DE', 'hannover', 'hanover'],
  ['DE', 'munich', 'munchen'], ['CH', 'geneve', 'geneva'], ['CH', 'luzern', 'lucerne'], ['ES', 'sevilla', 'seville'], ['ES', 'palma', 'mallorca', 'majorca'],
  ['ES', 'a coruna', 'la coruna', 'corunna'], ['IT', 'padova', 'padua'], ['IT', 'livorno', 'leghorn'], ['IT', 'siracusa', 'syracuse sicily'], ['IT', 'mantova', 'mantua'],
  ['IT', 'florence', 'firenze'], ['IT', 'turin', 'torino'], ['IT', 'palermo', 'sicily'], ['SE', 'goteborg', 'gothenburg'], ['GR', 'irakleion', 'heraklion', 'crete'],
  ['GR', 'rodos', 'rhodes'], ['CZ', 'prague', 'praha'], ['NL', 'the hague', 'den haag'],
];
/** Short forms people add after a city, such as "Dallas TX" or "London UK". */
const COUNTRY_SHORT: Record<string, string> = { GB: 'uk', US: 'usa', AE: 'uae' };
const STATES: Record<string, string> = Object.fromEntries(('Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,'
  + 'Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,'
  + 'Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,'
  + 'South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY,'
  + 'Alberta AB,British Columbia BC,Manitoba MB,New Brunswick NB,Newfoundland and Labrador NL,Nova Scotia NS,Ontario ON,Quebec QC,Saskatchewan SK').split(',').map((s) => [s.slice(0, -3), s.slice(-2).toLowerCase()]));
/** Vietnam merged its provinces in 2025, and the list's numbers now point at the wrong names. */
const NO_REGIONS = new Set(['VN']);
/** An airport this close to a city of the same name comes after the city. */
const OWN_AIRPORT_KM = 100;
/** Letters that do not split into a plain letter and an accent. */
const PLAIN: Record<string, string> = { ł: 'l', ø: 'o', æ: 'ae', ß: 'ss', đ: 'd', ð: 'd', ı: 'i', œ: 'oe', þ: 'th' };
/** An airport ranks like a city of this many people. */
const AIRPORT_WEIGHT = { large: 1_000_000, medium: 60_000, small: 5_000 };
const STARTS_BOOST = 10;
const EXACT_BOOST = 8;
/** Above any other score. */
const CODE_SCORE = 1e10;
/** Smaller places with a three-letter name, such as Man in India, come after the airport with that code. */
const KNOWN_TOWN = 50_000;

export const normalize = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[łøæßđðıœþ]/g, (c) => PLAIN[c]!).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const countryName = new Intl.DisplayNames(['en'], { type: 'region' });

function load(): Entry[] {
  const { regions, places } = PLACES;
  const countries = new Map<string, string>();
  const country = (code: string) => {
    if (!countries.has(code)) countries.set(code, countryName.of(code) ?? code);
    return countries.get(code)!;
  };
  const cities = places.map(([label, region, countryCode, lat, lon, population]): Entry => {
    const area = NO_REGIONS.has(countryCode) ? '' : regions[region]!;
    const detail = [...new Set([area, country(countryCode)])].filter((part) => part && part !== label).join(', ');
    const short = [COUNTRY_SHORT[countryCode], countryCode === 'US' || countryCode === 'CA' ? STATES[area.normalize('NFD').replace(/[\u0300-\u036f]/g, '')] : ''];
    return { name: normalize(label), area: normalize(`${detail} ${countryCode} ${short.join(' ')}`), weight: population, result: { label, detail, lat, lon, countryCode, city: true } };
  });
  const airports = AIRPORTS.map((a): Entry => {
    const detail = [a.city, country(a.countryCode)].filter(Boolean).join(', ');
    return {
      name: normalize(a.name), city: normalize(a.city), area: normalize(`${detail} ${a.countryCode} airport`), weight: AIRPORT_WEIGHT[a.size], code: a.code.toLowerCase(),
      result: { label: `${a.name} (${a.code})`, detail, lat: a.lat, lon: a.lon, countryCode: a.countryCode },
    };
  });
  const others = OTHER_NAMES.flatMap(([code, listed, ...typed]): Entry[] => {
    const city = cities.filter((c) => c.name === listed && c.result.countryCode === code).reduce<Entry | undefined>((a, b) => (!a || b.weight > a.weight ? b : a), undefined);
    return city ? typed.map((name) => ({ ...city, name })) : [];
  });
  return [...cities, ...others, ...airports];
}

/** Read at startup, so the first keystroke is not slow. */
const entries = load();

/** Every word must begin a word of the name or the area, and the first must begin one of the name, or of an airport's city. */
export function findPlaces(text: string, limit: number): GeocodeResult[] {
  const query = normalize(text);
  if (query.length < 2) return [];
  const words = query.split(' ');

  const found: { entry: Entry; score: number }[] = [];
  for (const entry of entries) {
    if (entry.code && (entry.code === query || `${entry.code} airport` === query)) {
      // A code is typed on purpose, so only a place of that very name comes first.
      found.push({ entry, score: CODE_SCORE });
      continue;
    }
    const name = ` ${entry.name}`;
    if (!name.includes(` ${words[0]}`) && !entry.city?.startsWith(words[0]!)) continue;
    if (words.length > 1 && !words.every((w) => name.includes(` ${w}`) || ` ${entry.area}`.includes(` ${w}`))) continue;
    const exact = entry.name === query || query.startsWith(`${entry.name} `);
    const starts = exact || entry.name.startsWith(query) || (words.length > 1 && entry.name.startsWith(words[0]!));
    const score = entry.weight * (starts ? STARTS_BOOST : 1) * (exact ? EXACT_BOOST : 1);
    found.push({ entry, score: entry.name === query && query.length === 3 && entry.weight >= KNOWN_TOWN ? score + CODE_SCORE : score });
  }
  // A whole city comes before its own airport.
  for (const { entry, score } of [...found]) {
    if (!entry.result.city || entry.name !== query) continue;
    for (const f of found) if (f.entry.code && f.entry.code !== query && f.score >= score && distanceKm(f.entry.result, entry.result) <= OWN_AIRPORT_KM) f.score = score - 1;
  }
  return [...new Set(found.sort((a, b) => b.score - a.score).map((f) => f.entry.result))].slice(0, limit);
}
