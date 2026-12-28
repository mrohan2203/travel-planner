import { randomUUID } from 'node:crypto';
import type { Money } from '../../../../shared/types.ts';
import { currencyOf } from '../../data/countries.ts';
import { convert, decimalsOf, money } from '../../util/money.ts';
import { ms } from '../../util/time.ts';
import type { Bookable, BookingConfirmation, BookingRequest, CancelRequest } from '../types.ts';
import { ProviderError } from '../types.ts';
import { SAMPLE_RATES } from './exchangeRates.ts';

/** A stable number in [0, 1) for a string, so the same search always gives the same schedule and fares. */
export function seeded(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** An estimated fare worked out in dollars and quoted in the local currency. */
export function localFare(usd: number, countryCode: string): Money {
  const local = convert(money(usd, 'USD'), currencyOf(countryCode), SAMPLE_RATES);
  // Large-denomination currencies are quoted in round figures.
  if ((SAMPLE_RATES[local.currency] ?? 1) < 50) return local;
  const step = 10 ** decimalsOf(local.currency) * (SAMPLE_RATES[local.currency]! > 1000 ? 100 : 10);
  return { ...local, amountMinor: Math.max(step, Math.round(local.amountMinor / step) * step) };
}

/**
 * Lets the demo UI make a chosen booking fail, to show rollback and re-planning.
 * It is keyed by idempotency key, so the same service still books on other trips.
 */
export class FailureSwitch {
  private readonly keys = new Set<string>();
  arm(idempotencyKey: string): void {
    this.keys.add(idempotencyKey);
  }
  isArmed(idempotencyKey: string): boolean {
    return this.keys.has(idempotencyKey);
  }
}

export interface MockOptions {
  failures?: FailureSwitch;
  latencyMs?: number;
}

/** Booking and cancellation shared by every mock: an in-memory ledger that honours idempotency keys. */
export abstract class MockBookable implements Bookable {
  abstract readonly name: string;
  protected abstract readonly prefix: string;
  private readonly ledger = new Map<string, BookingConfirmation>();
  private readonly options: MockOptions;

  constructor(options: MockOptions = {}) {
    this.options = options;
  }

  async book({ offer, idempotencyKey }: BookingRequest): Promise<BookingConfirmation> {
    await this.delay();
    const existing = this.ledger.get(idempotencyKey);
    if (existing) return existing;
    if (this.options.failures?.isArmed(idempotencyKey)) {
      throw new ProviderError('SOLD_OUT', `${offer.serviceName} is no longer available.`);
    }
    if (ms(offer.departAt) < Date.now()) {
      throw new ProviderError('OFFER_EXPIRED', `${offer.serviceName} has already left.`);
    }
    const confirmation = {
      confirmationId: `${this.prefix}-${randomUUID().slice(0, 8).toUpperCase()}`,
      fare: offer.fare,
    };
    this.ledger.set(idempotencyKey, confirmation);
    return confirmation;
  }

  async cancel({ idempotencyKey }: CancelRequest): Promise<void> {
    await this.delay();
    this.ledger.delete(idempotencyKey);
  }

  private delay(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.options.latencyMs ?? 0));
  }
}
