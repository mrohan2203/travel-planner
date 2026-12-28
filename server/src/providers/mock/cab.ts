import type { Money, Offer, Quote } from '../../../../shared/types.ts';
import { currencyOf, priceLevelOf } from '../../data/countries.ts';
import { taxiFare, taxiTariffAt } from '../../data/tariffs.ts';
import { airportsNear, townWithin } from '../../data/world.ts';
import { money } from '../../util/money.ts';
import { iso, localMinutes, MINUTE, ms, roundUp } from '../../util/time.ts';
import type { CabProvider, Coverage, GroundQuery } from '../types.ts';
import { localFare, MockBookable } from './support.ts';

/** Kinds of car rather than companies, because no cab company is connected yet. */
const SERVICES = [
  { id: 'taxi', name: 'Taxi', pickupMin: 5 },
  { id: 'ride-hailing', name: 'Ride-hailing car', pickupMin: 8 },
] as const;
const RIDE_HAILING_FACTOR = 1.12;

const MAX_KM_FROM_TOWN = 50;

/** Slow in town, faster once out on main roads. */
export function driveMinutes(roadKm: number): number {
  const city = Math.min(roadKm, 10);
  const suburban = Math.min(Math.max(roadKm - 10, 0), 40);
  const highway = Math.max(roadKm - 50, 0);
  return Math.max(4, Math.round((city / 25 + suburban / 50 + highway / 90) * 60));
}

function priceOf(
  service: 'taxi' | 'ride-hailing', { from, to, roadKm }: Pick<GroundQuery, 'from' | 'to' | 'roadKm'>, driveMin: number, departAt: string,
): { fare: Money; quote: Quote } {
  const factor = service === 'taxi' ? 1 : RIDE_HAILING_FACTOR;
  // A city's meter also covers the trip in from its airport.
  const tariff = taxiTariffAt(from) ?? taxiTariffAt(to);
  if (tariff?.currency !== undefined && tariff.currency === currencyOf(from.countryCode)) {
    const fare = money(taxiFare(tariff, roadKm, driveMin, from, to, Math.floor(localMinutes(departAt, from.timeZone) / 60)) * factor, tariff.currency);
    if (tariff.reported) {
      return { fare, quote: { kind: 'estimate', note: `Based on ${tariff.city} cab fares reported for ${tariff.source}. No official cab rate is set there.` } };
    }
    return service === 'taxi'
      ? { fare, quote: { kind: 'tariff', note: `Worked out from published ${tariff.city} taxi rates (${tariff.source}). Traffic, tolls and tips can change it.` } }
      : { fare, quote: { kind: 'estimate', note: `Based on ${tariff.city} taxi rates. Apps change their prices with demand.` } };
  }
  const usd = (3.5 + 1.35 * roadKm + 0.3 * driveMin) * priceLevelOf(from.countryCode) * factor;
  return {
    fare: localFare(usd, from.countryCode),
    quote: { kind: 'estimate', note: 'Typical cab price for this distance and country. Local taxi rates were not looked up.' },
  };
}

export class MockCabProvider extends MockBookable implements CabProvider {
  readonly name = 'Estimated cabs';
  protected readonly prefix = 'CAB';

  async coverage({ from }: GroundQuery): Promise<Coverage> {
    const served = townWithin(from, MAX_KM_FROM_TOWN) || airportsNear(from, 40, 1).length > 0;
    return served ? { available: true } : { available: false, reason: `no cabs operate near ${from.label}` };
  }

  async search({ from, to, roadKm, departAfter, arriveBy }: GroundQuery): Promise<Offer[]> {
    const driveMin = driveMinutes(roadKm);
    const offers: Offer[] = [];
    for (const service of SERVICES) {
      const earliest = roundUp(ms(departAfter) + service.pickupMin * MINUTE, 5);
      const departs = arriveBy
        ? Math.floor((ms(arriveBy) - driveMin * MINUTE) / (5 * MINUTE)) * 5 * MINUTE
        : earliest;
      if (departs < earliest) continue;
      const place = (p: { lat: number; lon: number }) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
      const serviceKey = `cab:${service.id}:${place(from)}:${place(to)}`;
      offers.push({
        offerId: `${serviceKey}@${iso(departs)}`,
        provider: this.name,
        mode: 'cab',
        serviceKey,
        serviceName: service.name,
        from,
        to,
        departAt: iso(departs),
        arriveAt: iso(departs + driveMin * MINUTE),
        distanceKm: roadKm,
        ...priceOf(service.id, { from, to, roadKm }, driveMin, iso(departs)),
        facts: [{ label: 'Car', value: 'Standard' }, { label: 'Seats', value: 'Up to 4' }],
      });
    }
    return offers;
  }
}
