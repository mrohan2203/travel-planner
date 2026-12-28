/** How times and amounts are written, in the app and in its emails. Without a `locale` they follow the browser. */
import type { FlightLabel, FlightLeg, Mode, Money, Place, Quote, Segment, Timing } from './types.ts';

type Zone = Pick<Place, 'timeZone'>;

export const MODE_LABEL: Record<Mode, string> = { walk: 'Walk', cab: 'Cab', transit: 'Transit', train: 'Train', flight: 'Flight' };

export function formatMoney({ amountMinor, currency }: Money, locale?: string): string {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  return format.format(amountMinor / 10 ** format.resolvedOptions().maximumFractionDigits!);
}

export function formatDuration(minutes: number): string {
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export const formatTime = (iso: string, place: Zone, locale?: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: place.timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export const formatDate = (iso: string, place: Zone, locale?: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: place.timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));

/** For times already given as the clock at an airport, such as "2027-01-01T08:40". */
const wallClock = (local: string, options: Intl.DateTimeFormatOptions, locale?: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(new Date(`${local}Z`));
export const clockTime = (local: string, locale?: string) => wallClock(local, { hour: '2-digit', minute: '2-digit' }, locale);
export const clockDate = (local: string, locale?: string) => wallClock(local, { weekday: 'short', day: 'numeric', month: 'short' }, locale);

export const stopsLabel = (flights: FlightLeg[]) =>
  flights.length === 1 ? 'non-stop' : `${flights.length - 1} ${flights.length === 2 ? 'stop' : 'stops'}`;

export const FLIGHT_LABEL: Record<FlightLabel, string> = {
  cheapest: 'Cheapest', fastest: 'Fastest', 'fewest-stops': 'Fewest stops', 'one-airline': 'One airline', 'good-balance': 'Good balance', 'leaves-earlier': 'Leaves earlier', 'leaves-later': 'Leaves later', 'your-pick': 'Your pick',
};

export const zoneName = (iso: string, place: Place) =>
  new Intl.DateTimeFormat(undefined, { timeZone: place.timeZone, timeZoneName: 'short' })
    .formatToParts(new Date(iso))
    .find((p) => p.type === 'timeZoneName')?.value ?? '';

export const formatKm = (km: number) => (km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`);

export const placeName = (p: Place) => (p.kind === 'airport' ? `${p.label} (${p.code})` : p.label);

export const QUOTE_LABEL: Record<Quote['kind'], string> = { live: 'Live price', tariff: 'Published rate', estimate: 'Estimate', entered: 'You entered' };

/** Says "About" when any part of a total is not a price on sale. */
export function formatTotal(total: Money, segments: Segment[], locale?: string): string {
  return `${segments.some((s) => s.quote.kind !== 'live' && s.quote.kind !== 'entered' && s.mode !== 'walk') ? 'About ' : ''}${formatMoney(total, locale)}`;
}

export const TIMING_LABEL: Record<Timing['kind'], string> = { live: 'live times', recorded: 'usual times', assumed: 'assumed times' };
