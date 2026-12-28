/**
 * What the airline itself charges, from the fares airlines sell through Duffel:
 * https://duffel.com/docs/api/offer-requests. One search covers every flight on
 * a route that day, so the flights a plan offers share it.
 */
import { z } from 'zod';
import { ONE_ADULT, seatsOf } from '../../../../shared/party.ts';
import type { Cabin, FlightLeg, Offer, Travellers } from '../../../../shared/types.ts';
import { money } from '../../util/money.ts';
import { iso, MINUTE } from '../../util/time.ts';
import { sameAirline, type AirlinePrice, type AirlinePriceSource } from './airlinePrices.ts';

const URL = 'https://api.duffel.com/air/offer_requests?return_offers=true&supplier_timeout=20000';
const TIMEOUT_MS = 30_000;
/** Airlines change prices all day, and every search counts towards the bill. */
const CACHE_MS = 10 * MINUTE;
/** Duffel prices people under 18 by age. These stand for 2 to 11, and under 2. */
const [CHILD_AGE, INFANT_AGE] = [8, 1];

const rule = z.object({ allowed: z.boolean(), penalty_amount: z.string().nullish(), penalty_currency: z.string().nullish() }).nullish();
const offer = z.object({
  total_amount: z.string().regex(/^\d+(\.\d+)?$/), total_currency: z.string().length(3), live_mode: z.boolean(),
  owner: z.object({ name: z.string() }),
  conditions: z.object({ refund_before_departure: rule, change_before_departure: rule }).nullish(),
  slices: z.array(z.object({
    fare_brand_name: z.string().nullish(),
    segments: z.array(z.object({
      marketing_carrier: z.object({ iata_code: z.string().nullish() }), marketing_carrier_flight_number: z.string(), departing_at: z.string(),
      passengers: z.array(z.object({ baggages: z.array(z.object({ type: z.string(), quantity: z.number() })).nullish() })).nullish(),
    })).min(1),
  })).length(1),
});
type DuffelOffer = z.infer<typeof offer>;

export class DuffelAirlinePrices implements AirlinePriceSource {
  private readonly token: string;
  private readonly cache = new Map<string, { at: number; answer: Promise<DuffelOffer[]> }>();

  constructor(token: string) {
    this.token = token;
  }

  async check({ flights = [], cabin = 'economy' }: Offer, party: Travellers = ONE_ADULT, { fresh = false } = {}): Promise<AirlinePrice | undefined> {
    if (!flights.length || flights.some((leg) => !leg.number)) throw new Error('A flight number is missing.');
    const offers = (await this.search(flights, party, cabin, fresh)).filter((o) => sameFlights(o, flights) && flights.some((leg) => sameAirline(leg.airline, o.owner.name)));
    if (!offers.length) return undefined;
    // A test token answers with made-up prices, which must never be shown as real ones.
    if (offers.some((o) => !o.live_mode)) throw new Error('The Duffel token is a test token, and its prices are not real.');
    const best = offers.reduce((low, o) => (Number(o.total_amount) < Number(low.total_amount) ? o : low));
    const site = flights.find((leg) => sameAirline(leg.airline, best.owner.name))!.airline;
    return {
      site, fare: money(Number(best.total_amount), best.total_currency),
      quote: { kind: 'live', note: `${site}'s own fare, through Duffel at ${iso(Date.now()).slice(11, 16)} UTC.` },
      includes: [best.slices[0]!.fare_brand_name, bagText(best, seatsOf(party)), ruleText('Refund', best.conditions?.refund_before_departure), ruleText('Change', best.conditions?.change_before_departure)].filter(Boolean).join(', ') || undefined,
    };
  }

  private search(flights: FlightLeg[], party: Travellers, cabin: Cabin, fresh: boolean): Promise<DuffelOffer[]> {
    for (const [key, { at }] of this.cache) if (Date.now() - at >= CACHE_MS) this.cache.delete(key);
    const data = {
      slices: [{ origin: flights[0]!.from.code, destination: flights.at(-1)!.to.code, departure_date: flights[0]!.departLocal.slice(0, 10) }],
      passengers: [
        ...Array.from({ length: party.adults }, () => ({ type: 'adult' })),
        ...Array.from({ length: party.children }, () => ({ age: CHILD_AGE })), ...Array.from({ length: party.infants }, () => ({ age: INFANT_AGE })),
      ],
      cabin_class: cabin === 'premium' ? 'premium_economy' : cabin, max_connections: Math.min(flights.length - 1, 2),
    };
    const key = JSON.stringify(data);
    const hit = this.cache.get(key);
    // Several flights are checked together, so one fresh answer serves them all.
    if (hit && (!fresh || Date.now() - hit.at < MINUTE)) return hit.answer;
    const answer = this.ask(data);
    this.cache.set(key, { at: Date.now(), answer });
    answer.catch(() => { if (this.cache.get(key)?.answer === answer) this.cache.delete(key); });
    return answer;
  }

  private async ask(data: object): Promise<DuffelOffer[]> {
    let response: Response;
    try {
      response = await fetch(URL, {
        method: 'POST', body: JSON.stringify({ data }), signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Duffel-Version': 'v2', Authorization: `Bearer ${this.token}` },
      });
    } catch {
      throw new Error('Duffel could not be reached.');
    }
    const answer = (await response.json().catch(() => undefined)) as { data?: { offers?: unknown[] }; errors?: { title?: string }[] } | undefined;
    if (!response.ok || !answer?.data) throw new Error(`Duffel answered ${response.status}${answer?.errors?.[0]?.title ? `: ${answer.errors[0].title}` : ''}.`);
    return (answer.data.offers ?? []).flatMap((o) => { const parsed = offer.safeParse(o); return parsed.success ? [parsed.data] : []; });
  }
}

const digits = (number: string) => number.replace(/^0+/, '');

/** The same flight numbers on the same local days, in the same order. */
function sameFlights({ slices }: DuffelOffer, flights: FlightLeg[]): boolean {
  const { segments } = slices[0]!;
  return segments.length === flights.length && segments.every((s, i) => {
    const [carrier, number] = flights[i]!.number!.split(' ') as [string, string | undefined];
    return s.marketing_carrier.iata_code === carrier && digits(s.marketing_carrier_flight_number) === digits(number ?? '') && s.departing_at.slice(0, 10) === flights[i]!.departLocal.slice(0, 10);
  });
}

/** The bags every traveller with a seat has on every flight. */
function bagText({ slices }: DuffelOffer, seats: number): string | undefined {
  const allowances = slices[0]!.segments.flatMap((s) => (s.passengers ?? []).slice(0, seats).map((p) => p.baggages ?? []));
  if (!allowances.length) return undefined;
  const least = (type: string) => Math.min(...allowances.map((bags) => bags.filter((b) => b.type === type).reduce((n, b) => n + b.quantity, 0)));
  const [cabin, checked] = [least('carry_on'), least('checked')];
  return `${cabin ? `${cabin} cabin` : 'no cabin'} and ${checked ? `${checked} checked` : 'no checked'} bag${seats > 1 ? ' each' : ''}`;
}

function ruleText(name: string, found: z.infer<typeof rule>): string | undefined {
  if (!found) return undefined;
  if (!found.allowed) return `no ${name.toLowerCase()}s`;
  if (found.penalty_amount == null) return `${name.toLowerCase()}s allowed, fee not stated`;
  return Number(found.penalty_amount) === 0 ? `free ${name.toLowerCase()}s` : `${name.toLowerCase()} fee ${found.penalty_amount} ${found.penalty_currency ?? ''}`.trim();
}
