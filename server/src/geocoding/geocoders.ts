import type { GeocodeResult } from '../../../shared/types.ts';
import { nearestCity } from '../data/world.ts';
import { distanceKm } from '../util/geo.ts';
import { findPlaces, normalize } from './places.ts';
import { SAMPLE_ADDRESSES } from './sampleAddresses.ts';
import { GeocoderError, type AddressSearch, type Geocoder } from './types.ts';

const MAX_RESULTS = 6;
const OSM = '© OpenStreetMap contributors';

async function getJson(url: URL, userAgent: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new GeocoderError(`Could not reach ${url.hostname}.`);
  }
  if (!response.ok) throw new GeocoderError(`${url.hostname} answered with status ${response.status}.`);
  return response.json();
}

const join = (...parts: (string | undefined)[]) => [...new Set(parts.filter(Boolean))].join(', ');

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: Partial<Record<'name' | 'housenumber' | 'street' | 'district' | 'city' | 'state' | 'postcode' | 'country' | 'countrycode' | 'type', string>>;
}

/** OpenStreetMap search built for search-as-you-type. No key needed. */
export class PhotonGeocoder implements Geocoder {
  readonly name = 'photon';
  readonly attribution = `${OSM}, search by Photon`;
  private readonly baseUrl: string;
  private readonly userAgent: string;

  constructor(baseUrl: string, userAgent: string) {
    this.baseUrl = baseUrl;
    this.userAgent = userAgent;
  }

  async search(text: string): Promise<GeocodeResult[]> {
    const url = new URL('/api/', this.baseUrl);
    url.search = new URLSearchParams({ q: text, limit: String(MAX_RESULTS), lang: 'en' }).toString();
    const { features = [] } = (await getJson(url, this.userAgent)) as { features?: PhotonFeature[] };
    return features.map(({ geometry, properties: p }) => {
      const street = [p.housenumber, p.street].filter(Boolean).join(' ');
      const label = p.name || street || p.city || p.country || text;
      return {
        label,
        detail: join(label === street ? undefined : street, p.district, p.city, p.state, p.postcode, p.country),
        lat: geometry.coordinates[1],
        lon: geometry.coordinates[0],
        countryCode: p.countrycode?.toUpperCase(),
        ...(p.type === 'city' ? { city: true } : {}),
      };
    });
  }
}

const CITY_TYPES = ['city', 'town', 'village', 'municipality'];

interface NominatimPlace {
  lat: string;
  lon: string;
  display_name: string;
  addresstype?: string;
  address?: { country_code?: string };
}

/**
 * Nominatim. The public server forbids autocomplete and allows one request a
 * second, so it is used only when someone asks for a search.
 */
export class NominatimGeocoder implements Geocoder {
  readonly name = 'nominatim';
  readonly attribution = OSM;
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(baseUrl: string, userAgent: string) {
    this.baseUrl = baseUrl;
    this.userAgent = userAgent;
  }

  async search(text: string): Promise<GeocodeResult[]> {
    const url = new URL('/search', this.baseUrl);
    url.search = new URLSearchParams({
      q: text, format: 'jsonv2', addressdetails: '1', limit: String(MAX_RESULTS), 'accept-language': 'en',
    }).toString();

    const request = this.queue.then(() => getJson(url, this.userAgent));
    this.queue = request.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    return ((await request) as NominatimPlace[]).map((p) => {
      const [first, second, ...rest] = p.display_name.split(', ');
      // "10, Downing Street, London" reads better with the number and street together.
      const numbered = second !== undefined && /^\d+\w?$/.test(first!);
      return {
        label: numbered ? `${first} ${second}` : first!,
        detail: (numbered ? rest : [second, ...rest]).filter(Boolean).join(', '),
        lat: Number(p.lat),
        lon: Number(p.lon),
        countryCode: p.address?.country_code?.toUpperCase(),
        ...(CITY_TYPES.includes(p.addresstype ?? '') ? { city: true } : {}),
      };
    });
  }
}

/** A short built-in list, for working offline. */
export class SampleGeocoder implements Geocoder {
  readonly name = 'sample';
  readonly attribution = 'Built-in sample addresses';

  async search(text: string): Promise<GeocodeResult[]> {
    const words = normalize(text).split(' ');
    return SAMPLE_ADDRESSES.filter((a) => words.every((w) => normalize(`${a.label} ${a.detail}`).includes(w))).slice(0, MAX_RESULTS);
  }
}

/** Enough cities found on this machine that the street server need not be asked. */
const ENOUGH_PLACES = 3;
/** Someone typing should not wait for a server that is down. */
const SUGGEST_TIMEOUT_MS = 2500;
const PAUSE_AFTER_FAILURE_MS = 60_000;
/** A city from two sources is one city when the points are this close. */
const SAME_PLACE_KM = 25;

/**
 * Puts the sources together. Suggestions come from the built-in cities and
 * airports first, then from a street server that allows search-as-you-type. A
 * full search goes to `full`, then to the street server if that is down.
 */
export class CombinedSearch implements AddressSearch {
  readonly name: string;
  readonly attribution: string;
  private readonly full: Geocoder;
  private readonly streets?: Geocoder;
  private readonly timeoutMs: number;
  private pausedUntil = 0;

  constructor(full: Geocoder, streets?: Geocoder, timeoutMs = SUGGEST_TIMEOUT_MS) {
    this.full = full;
    this.streets = streets;
    this.timeoutMs = timeoutMs;
    this.name = full.name;
    this.attribution = `${streets?.attribution ?? full.attribution}, cities from GeoNames`;
  }

  async suggest(text: string): Promise<GeocodeResult[]> {
    const places = findPlaces(text, MAX_RESULTS);
    if (!this.streets || places.length >= ENOUGH_PLACES || text.trim().length < 4 || Date.now() < this.pausedUntil) return places;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GeocoderError('Street suggestions took too long.')), this.timeoutMs);
      });
      return merge(places, await Promise.race([this.streets.search(text), late]));
    } catch (error) {
      this.pausedUntil = Date.now() + PAUSE_AFTER_FAILURE_MS;
      console.warn(`Street suggestions are off for a minute. ${(error as Error).message}`);
      return places;
    } finally {
      clearTimeout(timer);
    }
  }

  async search(text: string): Promise<GeocodeResult[]> {
    try {
      return await this.full.search(text);
    } catch (error) {
      const backup = this.streets && this.streets !== this.full ? await this.streets.search(text).catch(() => []) : [];
      const found = merge(findPlaces(text, MAX_RESULTS), backup);
      if (found.length) return found;
      throw error;
    }
  }
}

function merge(first: GeocodeResult[], second: GeocodeResult[]): GeocodeResult[] {
  const isNew = (r: GeocodeResult) => !first.some((f) => normalize(f.label) === normalize(r.label) && distanceKm(f, r) < SAME_PLACE_KM);
  return [...first, ...second.filter(isNew)].slice(0, MAX_RESULTS);
}

/** Adds "lat, lon" input and a memory of recent searches. */
export class CachedSearch implements AddressSearch {
  private readonly cache = new Map<string, GeocodeResult[]>();
  private readonly inner: AddressSearch;

  constructor(inner: AddressSearch) {
    this.inner = inner;
  }

  get name() { return this.inner.name; }
  get attribution() { return this.inner.attribution; }

  suggest(text: string) {
    // Not kept when empty, because the street server may only be down for a moment.
    return this.remember(`suggest ${text}`, text, () => this.inner.suggest(text), false);
  }

  search(text: string) {
    return this.remember(`search ${text}`, text, () => this.inner.search(text), true);
  }

  private async remember(name: string, text: string, find: () => Promise<GeocodeResult[]>, keepEmpty: boolean): Promise<GeocodeResult[]> {
    const point = parseCoordinates(text);
    if (point) return [point];
    const key = name.trim().toLowerCase();
    const hit = this.cache.get(key);
    if (hit) return hit;
    const results = await find();
    if (results.length || keepEmpty) {
      if (this.cache.size >= 500) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, results);
    }
    return results;
  }
}

export function parseCoordinates(text: string): GeocodeResult | undefined {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return undefined;
  const [lat, lon] = [Number(match[1]), Number(match[2])];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  const { city } = nearestCity({ lat, lon });
  return { label: `${lat}, ${lon}`, detail: `Map point, nearest city ${city.name}`, lat, lon, countryCode: city.countryCode };
}

export function createGeocoder(env: NodeJS.ProcessEnv): AddressSearch {
  const userAgent = env.GEOCODER_USER_AGENT || 'travel-planner/1.0';
  const photon = new PhotonGeocoder(env.PHOTON_URL || 'https://photon.komoot.io', userAgent);
  const suggestions = env.STREET_SUGGESTIONS || 'photon';
  if (!['photon', 'off'].includes(suggestions)) throw new Error(`STREET_SUGGESTIONS="${suggestions}" is not known. Use photon or off.`);
  const streets = suggestions === 'photon' ? photon : undefined;
  const name = env.GEOCODER || 'nominatim';
  switch (name) {
    case 'photon':
      return new CachedSearch(new CombinedSearch(photon, streets));
    case 'nominatim':
      return new CachedSearch(new CombinedSearch(new NominatimGeocoder(env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org', userAgent), streets));
    case 'sample': {
      const sample = new SampleGeocoder();
      return new CachedSearch(new CombinedSearch(sample, sample));
    }
    default:
      throw new Error(`GEOCODER="${name}" is not known. Use nominatim, photon or sample.`);
  }
}
