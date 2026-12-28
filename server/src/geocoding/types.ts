import type { GeocodeResult } from '../../../shared/types.ts';

/** One service that turns text into places. */
export interface Geocoder {
  readonly name: string;
  readonly attribution: string;
  search(text: string): Promise<GeocodeResult[]>;
}

/** What the app uses. `suggest` runs while someone types, `search` only when they ask for it. */
export interface AddressSearch extends Geocoder {
  suggest(text: string): Promise<GeocodeResult[]>;
}

export class GeocoderError extends Error {}
