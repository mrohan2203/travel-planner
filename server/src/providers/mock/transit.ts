import { DateTime } from 'luxon';
import type { Money, Offer, Place, Quote } from '../../../../shared/types.ts';
import { priceLevelOf } from '../../data/countries.ts';
import { NIGHT_ROUTES } from '../../data/nightTransit.ts';
import { transitHoursAt, TRANSIT_TARIFFS } from '../../data/tariffs.ts';
import { townWithin, TRANSIT_CITIES, type City } from '../../data/world.ts';
import { distanceKm } from '../../util/geo.ts';
import { money } from '../../util/money.ts';
import { atLocal, iso, localDate, localMinutes, MINUTE, minutesBetween, ms } from '../../util/time.ts';
import type { Coverage, GroundQuery, TransitProvider } from '../types.ts';
import { localFare, MockBookable } from './support.ts';

const DAY = 24 * 60;
/** How far people walk to a night bus. */
const NIGHT_STOP_KM = 1.5;
const WALK_MIN_PER_KM = 15;

/** Longer trips run less often: metro and bus, then regional lines, then coaches. */
const SERVICES = [
  { maxRoadKm: 60, name: 'Metro and bus', headwayMin: 10, kmh: 28, accessMin: 12, baseUsd: 2.5, usdPerKm: 0.06 },
  { maxRoadKm: 130, name: 'Regional express', headwayMin: 30, kmh: 55, accessMin: 20, baseUsd: 5, usdPerKm: 0.14 },
  { maxRoadKm: Infinity, name: 'Intercity coach', headwayMin: 120, kmh: 78, accessMin: 40, baseUsd: 8, usdPerKm: 0.08 },
];

/** Bigger cities have networks that reach further out, from 13 km up to 60 km. */
const networkRadiusKm = (city: City) => Math.min(60, 8 + 5 * Math.sqrt(city.population / 100_000));

/** Airport trains and buses usually cost more than an ordinary trip as long. */
const AIRPORT_EXTRA_USD = 6;

/** Coaches and regional trains stop in smaller towns than those with their own network. */
const COACH_TOWN = { population: 20_000, km: 10 };

const isServed = (p: Place, roadKm: number) =>
  (roadKm > SERVICES[0]!.maxRoadKm && townWithin(p, COACH_TOWN.km, COACH_TOWN.population)) || TRANSIT_CITIES.some((city) => Math.abs(city.lat - p.lat) < 0.6 && distanceKm(p, city) <= networkRadiusKm(city));

const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

function hoursAt(place: Place): { first: number; last: number } {
  const { first, last } = transitHoursAt(place);
  return { first: minutesOf(first), last: minutesOf(last) };
}

function isRunning(time: number, place: Place): boolean {
  const { first, last } = hoursAt(place);
  const minutes = localMinutes(iso(time), place.timeZone);
  return minutes >= first && minutes <= last;
}

/** The same time when service is running, else the next opening or the closing before it. */
function whenOpen(time: number, place: Place, look: 'ahead' | 'back'): number {
  if (isRunning(time, place)) return time;
  const { first, last } = hoursAt(place);
  const minutes = localMinutes(iso(time), place.timeZone);
  const shift = look === 'ahead' ? (first - minutes + DAY) % DAY : -((minutes - last + DAY) % DAY);
  return time + shift * MINUTE;
}

function priceOf(
  service: (typeof SERVICES)[number], { from, to, roadKm }: Pick<GroundQuery, 'from' | 'to' | 'roadKm'>,
): { fare: Money; quote: Quote } {
  const tariff = TRANSIT_TARIFFS.find((t) => distanceKm(from, t) <= t.radiusKm && distanceKm(to, t) <= t.radiusKm);
  const airport = [from, to].find((p) => p.kind === 'airport')?.code;
  const published = tariff?.fare(roadKm, airport);
  if (tariff && published !== undefined) {
    return {
      fare: money(published, tariff.currency),
      quote: { kind: 'tariff', note: `Published ${tariff.city} fare (${tariff.source}) for a trip this long. Your exact route can differ.` },
    };
  }
  const usd = service.baseUsd + service.usdPerKm * roadKm + (airport ? AIRPORT_EXTRA_USD : 0);
  return {
    fare: localFare(usd * priceLevelOf(from.countryCode), from.countryCode),
    quote: { kind: 'estimate', note: 'Typical fare for this distance and country.' },
  };
}

export class MockTransitProvider extends MockBookable implements TransitProvider {
  readonly name = 'Estimated transit';
  protected readonly prefix = 'TRN';

  async coverage(query: GroundQuery): Promise<Coverage> {
    const { from, to, departAfter, arriveBy } = query;
    for (const place of [from, to]) {
      if (!isServed(place, query.roadKm)) return { available: false, reason: `no transit service near ${place.label}` };
    }
    const wanted = arriveBy ? ms(arriveBy) - this.minutes(query) * MINUTE : ms(departAfter);
    const [best] = await this.search(query);
    // The last service can leave a few minutes before the traveller is there, so look at what was found and not only at the clock.
    if (isRunning(wanted, from) && best && Math.abs(ms(best.departAt) - wanted) < serviceFor(query).headwayMin * MINUTE) return { available: true };
    const reason = 'no transit found at that hour';
    if (!best) return { available: false, reason };
    const waitMin = arriveBy ? minutesBetween(best.arriveAt, arriveBy) : minutesBetween(departAfter, best.departAt);
    return { available: true, reason, waitMin };
  }

  async search(query: GroundQuery): Promise<Offer[]> {
    const { from, departAfter, arriveBy } = query;
    const service = serviceFor(query);
    const step = service.headwayMin * MINUTE;
    const duration = this.minutes(query) * MINUTE;
    const up = (time: number) => Math.ceil(time / step) * step;
    const down = (time: number) => Math.floor(time / step) * step;

    // The best service first, then the one after it (or before it, when arriving by a set time).
    const wanted = arriveBy ? down(ms(arriveBy) - duration) : up(ms(departAfter));
    const first = arriveBy ? down(whenOpen(wanted, from, 'back')) : up(whenOpen(wanted, from, 'ahead'));
    const ordinary = [first, arriveBy ? first - step : first + step]
      .filter((departs) => departs >= ms(departAfter) && isRunning(departs, from))
      .map((departs) => this.ordinary(query, service, departs, departs + duration));
    if (isRunning(wanted, from)) return ordinary;
    return [...ordinary, ...nightBuses(query).map((bus) => ({ ...bus, provider: this.name }))]
      .sort((a, b) => (arriveBy ? ms(b.departAt) - ms(a.departAt) : ms(a.arriveAt) - ms(b.arriveAt)));
  }

  private minutes(query: GroundQuery): number {
    const { accessMin, kmh } = serviceFor(query);
    return Math.round(accessMin + (query.roadKm / kmh) * 60);
  }

  private ordinary({ from, to, roadKm }: GroundQuery, service: (typeof SERVICES)[number], departs: number, arrives: number): Offer {
    const serviceKey = `transit:${ends(from, to)}@${iso(departs)}`;
    return {
      offerId: serviceKey,
      provider: this.name,
      mode: 'transit',
      serviceKey,
      serviceName: service.name,
      from,
      to,
      departAt: iso(departs),
      arriveAt: iso(arrives),
      distanceKm: roadKm,
      ...priceOf(service, { from, to, roadKm }),
      facts: [{ label: 'Runs', value: `Every ${service.headwayMin} min (assumed)` }, { label: 'Walk to stops', value: 'Included in time' }],
    };
  }
}

const serviceFor = ({ roadKm }: GroundQuery) => SERVICES.find((s) => roadKm <= s.maxRoadKm)!;
const ends = (from: Place, to: Place) => [from, to].map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(':');

/** Night buses that stop near both ends and fit the times asked for. */
function nightBuses({ from, to, roadKm, departAfter, arriveBy }: GroundQuery): Omit<Offer, 'provider'>[] {
  return NIGHT_ROUTES.flatMap((night) => {
    const nearest = (p: Place) => night.stops.reduce((a, b) => (distanceKm(p, b) < distanceKm(p, a) ? b : a));
    const [on, off] = [nearest(from), nearest(to)];
    if (on === off || distanceKm(from, on) > NIGHT_STOP_KM || distanceKm(to, off) > NIGHT_STOP_KM) return [];

    const length = night.stops.at(-1)!.min;
    const outward = on.min < off.min;
    const untilBoarding = outward ? on.min : length - on.min;
    const rideMin = Math.abs(off.min - on.min);
    const walks = [distanceKm(from, on), distanceKm(to, off)].map((km) => Math.ceil(km * WALK_MIN_PER_KM)) as [number, number];
    const today = localDate(arriveBy ?? departAfter, night.timeZone);
    return [-1, 0, 1].flatMap((day) => (outward ? night.out : night.back).map((clock) => {
      const date = DateTime.fromISO(today).plus({ days: day }).toISODate()!;
      const boards = ms(atLocal(date, clock, night.timeZone)) + untilBoarding * MINUTE;
      return { boards, departs: boards - walks[0] * MINUTE, arrives: boards + (rideMin + walks[1]) * MINUTE };
    }))
      .filter(({ departs, arrives }) => departs >= ms(departAfter) && (!arriveBy || arrives <= ms(arriveBy)))
      .map(({ boards, departs, arrives }) => {
        const serviceKey = `transit:${night.route}:${ends(from, to)}@${iso(departs)}`;
        return {
          offerId: serviceKey, mode: 'transit' as const, serviceKey, serviceName: `Night bus ${night.route}`, from, to,
          departAt: iso(departs), arriveAt: iso(arrives), distanceKm: roadKm,
          fare: money(night.fare(rideMin / length), night.currency),
          quote: { kind: 'estimate' as const, note: `Based on reported ${night.operator} night fares.` },
          link: { url: night.timetable, label: `${night.operator} night timetable` },
          facts: [
            { label: 'Board', value: on.name },
            { label: 'Bus leaves', value: `${DateTime.fromMillis(boards, { zone: night.timeZone }).toFormat('hh:mm a')} (estimated)` },
            { label: 'Get off', value: off.name },
            { label: 'Walk to stops', value: 'Included in time' },
          ],
        };
      });
  });
}
