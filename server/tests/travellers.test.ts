import { describe, expect, it } from 'vitest';
import { partyProblem, partyText } from '../../shared/party.ts';
import type { Offer, Travellers } from '../../shared/types.ts';
import { segmentsOf } from '../src/booking/bookingAgent.ts';
import { openChecklist, reportSegment } from '../src/booking/checklist.ts';
import { flightToCheck, recordPriceCheck } from '../src/booking/priceCheck.ts';
import { createProviders } from '../src/providers/registry.ts';
import { makePlanner, planTrip, trip } from './helpers.ts';

const party = (adults: number, children = 0, infants = 0): Travellers => ({ adults, children, infants });
const fares = async (travellers?: Travellers) => {
  const itinerary = await planTrip(trip('newYork', 'london', { travellers }));
  const [transit, flight] = segmentsOf(itinerary);
  return { transit: transit!.fare.amountMinor, flight: flight!.fare.amountMinor, cab: transit!.alternative!.fare.amountMinor };
};

describe('several travellers', () => {
  it('prices every part for the whole party', async () => {
    const [one, four, five] = await Promise.all([fares(), fares(party(2, 1, 1)), fares(party(5))]);
    // Three seats and an infant on a lap. The bus takes three fares, and one cab holds four people.
    expect(four.flight / one.flight).toBeCloseTo(3.1, 2);
    expect(four.transit).toBe(one.transit * 3);
    expect(four.cab).toBe(one.cab);
    expect(five.flight).toBe(one.flight * 5);
    expect(five.cab).toBe(one.cab * 2);
  });

  it('refuses a party that cannot be booked together', () => {
    expect(partyProblem(party(2, 7, 2))).toBeUndefined();
    expect(partyProblem(party(5, 5))).toContain('at most 9');
    expect(partyProblem(party(1, 0, 2))).toContain('Each infant needs an adult');
    expect(partyProblem(party(5, 0, 5))).toContain('at most 4');
    expect(partyText(party(1, 2))).toBe('1 adult, 2 children');
  });
});

describe('checking a price again', () => {
  const start = async () => {
    const itinerary = await planTrip(trip('newYork', 'london'));
    const flight = segmentsOf(itinerary).find((s) => s.mode === 'flight')!;
    flight.quote = { kind: 'live', note: 'Live.' };
    const booking = openChecklist(itinerary);
    const offer = (amountMinor: number): Offer => ({ ...structuredClone(flight), fare: { amountMinor, currency: flight.fare.currency }, link: { url: 'https://kiwi.com/u/new', label: '' } });
    return { booking, flight, offer, record: booking.segments[0]! };
  };

  it('moves the trip to the new price, and says what it was', async () => {
    const { booking, flight, offer, record } = await start();
    const total = booking.itinerary.totalFare.amountMinor;
    expect(flightToCheck(booking, flight.id)?.id).toBe(flight.id);
    recordPriceCheck(booking, flight.id, offer(flight.fare.amountMinor + 1000));
    expect(record.priceCheck).toMatchObject({ result: 'changed', was: flight.fareInDisplayCurrency });
    expect(booking.itinerary.totalFare.amountMinor).toBe(total + 1000);
    expect(record.links!.some((l) => l.url === 'https://kiwi.com/u/new')).toBe(true);
    // Not twice in a minute.
    expect(flightToCheck(booking, flight.id)).toBeUndefined();
    expect(flightToCheck(booking, flight.id, Date.now() + 61_000)).toBeDefined();
    recordPriceCheck(booking, flight.id, offer(flight.fare.amountMinor + 1000));
    expect(record.priceCheck!.result).toBe('same');
    reportSegment(booking, flight.id, { outcome: 'booked' });
    expect(booking.totalFare.amountMinor).toBe(flight.fareInDisplayCurrency.amountMinor + 1000);
    expect(flightToCheck(booking, flight.id, Date.now() + 61_000)).toBeUndefined();
  });

  it('tells a flight that is gone from a source that is down', async () => {
    const { booking, flight, offer, record } = await start();
    recordPriceCheck(booking, flight.id, 'failed');
    expect(record.priceCheck!.result).toBe('failed');
    expect(flightToCheck(booking, flight.id)).toBeDefined();
    recordPriceCheck(booking, flight.id, undefined);
    expect(record.priceCheck!.result).toBe('missing');

    const providers = createProviders({});
    const answer = async (offers: Offer[]) => { providers.flight.search = async () => offers; return makePlanner(providers).findAgain(flight, booking.itinerary.request); };
    expect((await answer([offer(5)]))!.fare.amountMinor).toBe(5);
    expect(await answer([{ ...offer(5), serviceKey: 'another' }])).toBeUndefined();
    const estimate: Offer = { ...offer(5), quote: { kind: 'estimate', note: '', liveFailed: true } };
    await expect(answer([estimate])).rejects.toThrow('did not answer');
  });

  it('leaves estimates and prices the traveller typed in alone', async () => {
    const { booking, flight } = await start();
    const s = segmentsOf(booking.itinerary).find((x) => x.id === flight.id)!;
    s.quote = { kind: 'estimate', note: '' };
    expect(flightToCheck(booking, flight.id)).toBeUndefined();
  });
});
