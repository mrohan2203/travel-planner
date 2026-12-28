import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeocoder, NominatimGeocoder, parseCoordinates, PhotonGeocoder } from '../src/geocoding/geocoders.ts';
import { findPlaces } from '../src/geocoding/places.ts';

const answer = (body: unknown, status = 200) => {
  const fetchMock = vi.fn(async (_url: URL) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('geocoders', () => {
  it('reads a Photon street address and caches the search', async () => {
    const fetchMock = answer({
      features: [{
        geometry: { coordinates: [-0.1276, 51.5034] },
        properties: { housenumber: '10', street: 'Downing Street', city: 'London', postcode: 'SW1A 2AA', country: 'United Kingdom', countrycode: 'GB' },
      }],
    });
    const geocoder = createGeocoder({ GEOCODER: 'photon', PHOTON_URL: 'https://photon.example' });
    const [result] = await geocoder.search('10 Downing St');
    expect(result).toEqual({
      label: '10 Downing Street', detail: 'London, SW1A 2AA, United Kingdom', lat: 51.5034, lon: -0.1276, countryCode: 'GB',
    });
    await geocoder.search('10 downing st ');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0].searchParams.get('q')).toBe('10 Downing St');
  });

  it('reads a Nominatim address', async () => {
    answer([{ lat: '51.5034', lon: '-0.1276', display_name: '10, Downing Street, London, United Kingdom', address: { country_code: 'gb' } }]);
    const [result] = await new NominatimGeocoder('https://nominatim.example', 'test').search('10 Downing St');
    expect(result).toMatchObject({ label: '10 Downing Street', detail: 'London, United Kingdom', countryCode: 'GB' });
  });

  it('marks whole cities, from every source', async () => {
    expect(findPlaces('Dallas', 1)[0]!.city).toBe(true);
    expect(findPlaces('JFK', 1)[0]!.city).toBeUndefined();
    answer([{ lat: '32.7', lon: '-96.7', display_name: 'Dallas, Texas', addresstype: 'city' }, { lat: '32.7', lon: '-96.7', display_name: 'Main Street, Dallas', addresstype: 'road' }]);
    expect((await new NominatimGeocoder('https://nominatim.example', 'test').search('Dallas')).map((r) => r.city)).toEqual([true, undefined]);
    answer({ features: ['city', 'street'].map((type) => ({ geometry: { coordinates: [-96.7, 32.7] }, properties: { name: 'Dallas', type } })) });
    expect((await new PhotonGeocoder('https://photon.example', 'test').search('Dallas')).map((r) => r.city)).toEqual([true, undefined]);
  });

  it('reports an outage', async () => {
    answer({}, 503);
    await expect(new PhotonGeocoder('https://photon.example', 'test').search('x')).rejects.toThrow('status 503');
  });

  it('accepts coordinates only when they are on the globe', () => {
    expect(parseCoordinates('48.8584, 2.2945')).toMatchObject({ lat: 48.8584, lon: 2.2945 });
    expect(parseCoordinates('95, 10')).toBeUndefined();
    expect(parseCoordinates('10 Main Street')).toBeUndefined();
  });
});

describe('suggestions while typing', () => {
  const first = (text: string) => { const r = findPlaces(text, 6)[0]; return r && `${r.label}, ${r.detail}`; };

  it.each([
    ['dall', 'Dallas, Texas, United States'], ['Dallas', 'Dallas, Texas, United States'], ['Chennai', 'Chennai, Tamil Nadu, India'],
    ['Bangalore', 'Bengaluru, Karnataka, India'], ['portland maine', 'Portland, Maine, United States'], ['York', 'York, England, United Kingdom'],
    ['sao pau', 'São Paulo, Brazil'], ['JFK', 'John F. Kennedy International Airport (JFK), New York, United States'],
    ['heathrow', 'London Heathrow Airport (LHR), London, United Kingdom'],
  ])('finds %s', (text, expected) => expect(first(text)).toBe(expected));

  const street = { features: [{ geometry: { coordinates: [-0.1276, 51.5034] }, properties: { housenumber: '10', street: 'Downing Street', city: 'London', countrycode: 'GB' } }] };

  it('needs no server for a city, and asks only Photon for a street', async () => {
    const fetchMock = answer(street);
    const geocoder = createGeocoder({});
    expect((await geocoder.suggest('Dallas'))[0]!.label).toBe('Dallas');
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await geocoder.suggest('10 downing'))[0]!.label).toBe('10 Downing Street');
    expect(fetchMock.mock.calls.map(([url]) => url.hostname)).toEqual(['photon.komoot.io']);
  });

  it('never sends typing to Nominatim, even when Photon is down or off', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = answer({}, 503);
    const geocoder = createGeocoder({});
    expect(await geocoder.suggest('10 downing')).toEqual([]);
    expect(await geocoder.suggest('10 downing s')).toEqual([]);
    expect(fetchMock.mock.calls.map(([url]) => url.hostname)).toEqual(['photon.komoot.io']);
    await createGeocoder({ STREET_SUGGESTIONS: 'off' }).suggest('10 downing');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still finds cities by full search when every server is down', async () => {
    answer({}, 503);
    expect((await createGeocoder({}).search('Chennai'))[0]!.label).toBe('Chennai');
    await expect(createGeocoder({}).search('10 downing street')).rejects.toThrow('status 503');
  });
});
