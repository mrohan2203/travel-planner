import type { Offer, Place } from '../../../../shared/types.ts';
import { railOperator, RAIL_NETWORKS, type RailNetwork } from '../../data/stations.ts';
import { timeZoneAt } from '../../data/world.ts';
import { distanceKm, type Point } from '../../util/geo.ts';
import { iso, localMinutes, MINUTE, ms } from '../../util/time.ts';
import type { TrainProvider } from '../types.ts';
import { localFare, MockBookable, seeded } from './support.ts';

const TRACK_FACTOR = 1.2;
const FIRST_TRAIN = 6 * 60;
const LAST_TRAIN = 21 * 60;

function nearestStation(network: RailNetwork, p: Point) {
  let best: { place: Place; km: number } | undefined;
  for (const [code, name, countryCode, lat, lon] of network.stations) {
    const km = distanceKm(p, { lat, lon });
    if (!best || km < best.km) {
      best = { km, place: { label: name, lat, lon, countryCode, timeZone: timeZoneAt({ lat, lon }), kind: 'station', code } };
    }
  }
  return best!;
}

const networkOf = (from: Place): RailNetwork | undefined =>
  RAIL_NETWORKS.find((n) => n.stations.some(([code, name]) => code === from.code && name === from.label));

export class MockTrainProvider extends MockBookable implements TrainProvider {
  readonly name = 'Estimated trains';
  protected readonly prefix = 'RAIL';

  async findRoute(from: Place, to: Place, searchKm: number) {
    let best: { from: Place; to: Place; km: number } | undefined;
    for (const network of RAIL_NETWORKS) {
      const a = nearestStation(network, from);
      const b = nearestStation(network, to);
      if (a.km > searchKm || b.km > searchKm || a.place.code === b.place.code) continue;
      if (!best || a.km + b.km < best.km) best = { from: a.place, to: b.place, km: a.km + b.km };
    }
    return best && { from: best.from, to: best.to };
  }

  async search({ from, to, departAfter }: { from: Place; to: Place; departAfter: string }): Promise<Offer[]> {
    const network = networkOf(from);
    if (!network) return [];
    const km = distanceKm(from, to) * TRACK_FACTOR;
    const durationMin = Math.round((km / network.speedKmh) * 60) + 5;
    const minutePast = Math.floor(seeded(`${from.code}-${to.code}`) * 12) * 5;

    // One train an hour. Look far enough ahead to reach tomorrow's first few.
    const offers: Offer[] = [];
    let departs = Math.floor(ms(departAfter) / (60 * MINUTE)) * 60 * MINUTE + minutePast * MINUTE;
    for (let i = 0; i < 36 && offers.length < 4; i++, departs += 60 * MINUTE) {
      const local = localMinutes(iso(departs), from.timeZone);
      if (departs < ms(departAfter) || local < FIRST_TRAIN || local > LAST_TRAIN) continue;
      const serviceKey = `train:${network.id}:${from.code}-${to.code}@${iso(departs)}`;
      const usd = Math.max(8, km * network.usdPerKm);
      offers.push({
        offerId: serviceKey,
        provider: this.name,
        mode: 'train',
        serviceKey,
        serviceName: railOperator(network, from, to),
        from,
        to,
        departAt: iso(departs),
        arriveAt: iso(departs + durationMin * MINUTE),
        distanceKm: km,
        fare: localFare(usd, from.countryCode),
        quote: {
          kind: 'estimate',
          note: 'Typical standard-class fare for the distance, and trains cost less when booked early.',
        },
        timing: { kind: 'assumed', note: 'Trains are assumed to leave every hour.' },
        facts: [{ label: 'Class', value: 'Standard' }, { label: 'Runs', value: 'Hourly (assumed)' }, { label: 'Changes', value: 'Possible' }],
      });
    }
    return offers;
  }
}
