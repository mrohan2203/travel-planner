/** What to know about each change of plane: long nights, separate tickets and passport control. */
import type { BorderNote, FlightLeg, Offer, StopCheck } from '../../../shared/types.ts';
import { separateAt } from '../data/alliances.ts';
import { countryName, entryRules, transitNote } from '../data/borders.ts';
import { airportByCode, cityOf } from '../data/world.ts';
import { DEFAULT_TIMING_BUFFERS } from '../rules/thresholds.ts';
import { distanceKm } from '../util/geo.ts';

const NIGHT = { from: 0, to: 5 * 60 };
/** This much of the night in the airport counts as overnight. */
const OVERNIGHT_MIN = 180;

/** Minutes of a wait that fall between midnight and 05:00. Both times are the airport's own clock. */
function nightMinutes(arriveLocal: string, minutes: number): number {
  const start = Number(arriveLocal.slice(11, 13)) * 60 + Number(arriveLocal.slice(14, 16));
  let total = 0;
  for (let day = 0; day * 1440 < start + minutes; day++) {
    total += Math.max(0, Math.min(start + minutes, day * 1440 + NIGHT.to) - Math.max(start, day * 1440 + NIGHT.from));
  }
  return total;
}

/** Out and back is worth it from this long in the city itself. */
const CITY_WORTH_MIN = 120;
const DAYTIME = { from: 8 * 60, to: 21 * 60 };
/** Average speed into town with traffic, and the minutes to find the ride. */
const [INTO_TOWN_KMH, FIND_RIDE_MIN] = [40, 10];

/** Time in the city between two flights, once passport control, the ride both ways and check-in are taken off. */
function cityTime(leg: FlightLeg, next: FlightLeg, wait: number): StopCheck['city'] {
  const airport = airportByCode(leg.to.code);
  const city = airport && cityOf(airport);
  if (!city) return undefined;
  const ride = Math.round((distanceKm(airport, city) * 1.3 / INTO_TOWN_KMH) * 60) + FIND_RIDE_MIN;
  const arrive = Number(leg.arriveLocal.slice(11, 13)) * 60 + Number(leg.arriveLocal.slice(14, 16));
  const abroad = (code: string) => airportByCode(code)?.countryCode !== airport.countryCode;
  const b = DEFAULT_TIMING_BUFFERS;
  const start = arrive + (abroad(leg.from.code) ? b.internationalArrivalMin : b.domesticArrivalMin) + ride;
  const end = arrive + wait - (abroad(next.to.code) ? b.internationalCheckInMin : b.domesticCheckInMin) - ride;
  // The best single day of it. A wait can run past midnight.
  let minutes = 0;
  for (let day = 0; day * 1440 < end; day++) minutes = Math.max(minutes, Math.min(end, day * 1440 + DAYTIME.to) - Math.max(start, day * 1440 + DAYTIME.from));
  return minutes >= CITY_WORTH_MIN ? { name: city.name, minutes: Math.floor(minutes / 15) * 15 } : undefined;
}

export function stopChecks(offer: Offer): StopCheck[] {
  const { flights = [], from, to } = offer;
  const countryOf = (code: string) => airportByCode(code)?.countryCode;
  return flights.slice(0, -1).map((leg, i): StopCheck => {
    const next = flights[i + 1]!;
    const country = countryOf(leg.to.code) ?? '';
    const minutes = leg.layoverMin ?? 0;
    const separateTickets = separateAt(offer, i);
    // At home, or once already in the destination country, no other country's rules apply.
    const abroad = country && country !== from.countryCode && country !== to.countryCode;
    const city = cityTime(leg, next, minutes);
    const note = abroad ? transitNote(country, countryOf(leg.from.code) ?? '', countryOf(next.to.code) ?? '') : undefined;
    return {
      ...(city ? { city } : {}),
      airport: leg.to.name, code: leg.to.code, country: country && countryName(country), minutes, separateTickets,
      overnight: nightMinutes(leg.arriveLocal, minutes) >= OVERNIGHT_MIN,
      ...(note ? { border: separateTickets ? { ...note, text: `${note.text} With separate tickets you may have to enter the country to collect your bags.` } : note } : {}),
    };
  });
}

export const entryNote = ({ from, to }: Offer): { entry?: BorderNote } => (from.countryCode === to.countryCode ? {} : { entry: entryRules(to.countryCode) });
