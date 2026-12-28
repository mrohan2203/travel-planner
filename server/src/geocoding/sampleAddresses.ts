import type { GeocodeResult } from '../../../shared/types.ts';

const row = (label: string, detail: string, countryCode: string, lat: number, lon: number): GeocodeResult => ({
  label, detail, countryCode, lat, lon,
});

export const SAMPLE_ADDRESSES: GeocodeResult[] = [
  row('350 5th Avenue', 'Empire State Building, New York, NY 10118, United States', 'US', 40.7484, -73.9857),
  row('30 Rockefeller Plaza', 'New York, NY 10112, United States', 'US', 40.759, -73.9794),
  row('1600 Pennsylvania Avenue NW', 'Washington, DC 20500, United States', 'US', 38.8977, -77.0365),
  row('1 Ferry Building', 'San Francisco, CA 94111, United States', 'US', 37.7955, -122.3937),
  row('2005 Kalia Road', 'Honolulu, HI 96815, United States', 'US', 21.2828, -157.8374),
  row('10 Downing Street', 'London SW1A 2AA, United Kingdom', 'GB', 51.5034, -0.1276),
  row('221B Baker Street', 'London NW1 6XE, United Kingdom', 'GB', 51.5238, -0.1586),
  row('5 Avenue Anatole France', 'Eiffel Tower, 75007 Paris, France', 'FR', 48.8584, 2.2945),
  row('Platz der Republik 1', 'Reichstag, 11011 Berlin, Germany', 'DE', 52.5186, 13.3762),
  row('Carrer de Mallorca 401', 'Sagrada Familia, 08013 Barcelona, Spain', 'ES', 41.4036, 2.1744),
  row('1-1 Marunouchi', 'Chiyoda City, Tokyo 100-0005, Japan', 'JP', 35.6812, 139.7671),
  row('1-1 Osakajo', 'Osaka Castle, Chuo Ward, Osaka 540-0002, Japan', 'JP', 34.6873, 135.5262),
  row('24 Mahatma Gandhi Road', 'Bengaluru, Karnataka 560001, India', 'IN', 12.9753, 77.6069),
  row('10 Marina Boulevard', 'Singapore 018983', 'SG', 1.2806, 103.8545),
  row('Bennelong Point', 'Sydney Opera House, Sydney NSW 2000, Australia', 'AU', -33.8568, 151.2153),
  row('Avenida Paulista 1578', 'Sao Paulo, SP 01310-200, Brazil', 'BR', -23.5614, -46.6559),
  row('19 Dock Road', 'V&A Waterfront, Cape Town 8001, South Africa', 'ZA', -33.9058, 18.4205),
];
