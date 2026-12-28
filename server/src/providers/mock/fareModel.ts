/**
 * Typical one-way economy fares in US dollars, for when no live source is set
 * up. The shape was fitted by hand to published averages: OAG's fares on the
 * busiest routes and the US Bureau of Transportation Statistics averages. A
 * real fare can easily be a third higher or lower.
 */

/** Domestic markets that are clearly cheaper or dearer than their distance suggests. */
const DOMESTIC: Record<string, { fixedUsd?: number; factor: number }> = {
  US: { fixedUsd: 170, factor: 0.8 }, CA: { fixedUsd: 170, factor: 0.8 }, CN: { factor: 1.4 }, IN: { factor: 0.75 },
  JP: { factor: 0.75 }, KR: { factor: 0.4 }, VN: { factor: 0.4 }, SA: { factor: 0.7 },
};

const LOW_COST = new Set([
  'Ryanair', 'Ryanair UK', 'easyJet', 'Wizz Air', 'Wizz Air Malta', 'Wizz Air UK', 'Wizz Air Abu Dhabi', 'Vueling', 'Volotea', 'Pegasus', 'AJet',
  'Transavia', 'Transavia France', 'Eurowings', 'Norwegian Air Shuttle', 'Norwegian Air Sweden', 'Jet2', 'Frontier Airlines', 'Allegiant Air',
  'Breeze Airways', 'Avelo Airlines', 'Sun Country Airlines', 'Flair Airlines', 'Volaris', 'VivaAerobus', 'JetSMART', 'Sky Airline', 'Wingo',
  'IndiGo', 'SpiceJet', 'Air India Express', 'AirAsia', 'Thai AirAsia', 'Indonesia AirAsia', 'Philippines AirAsia', 'AirAsia X', 'Thai AirAsia X',
  'Scoot', 'Jetstar', 'Jetstar Japan', 'Peach Aviation', 'Spring Airlines', 'VietJet Air', 'Thai Vietjet Air', 'Cebu Pacific Air', 'Lion Air',
  'Thai Lion Air', 'Nok Air', 'Citilink', 'HK Express', 'Tigerair Taiwan', 'Jeju Air', 'Jin Air', "T'way Air", 'Air Busan', 'Eastar Jet',
  'Zipair Tokyo', 'flydubai', 'Air Arabia', 'Flynas', 'Flyadeal', 'Jazeera Airways', 'Salam Air', 'Norse Atlantic Airways', 'French Bee',
]);

export function typicalFareUsd(trip: {
  km: number; fromCountry: string; toCountry: string; airline: string; stops: number; daysAhead: number;
}): number {
  const domestic = trip.fromCountry === trip.toCountry ? DOMESTIC[trip.fromCountry] : undefined;
  let usd = (25 + (domestic?.fixedUsd ?? 0) + 0.22 * trip.km ** 0.87) * (domestic?.factor ?? 1);
  if (LOW_COST.has(trip.airline)) usd *= 0.8;
  if (trip.stops > 0) usd *= 0.92;
  return usd * (trip.daysAhead < 7 ? 1.35 : trip.daysAhead < 21 ? 1.15 : 1);
}
