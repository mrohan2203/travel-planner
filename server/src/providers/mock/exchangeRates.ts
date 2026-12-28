import type { ExchangeRates, RateTable } from '../types.ts';

/** Units per 1 USD, saved in the code. Used for estimates and when live rates cannot be loaded. */
export const SAMPLE_RATES: Record<string, number> = {
  USD: 1, EUR: 0.935, GBP: 0.782, CAD: 1.44, MXN: 19.9, BRL: 5.65, CLP: 1015, COP: 3410, PEN: 3.49,
  CHF: 0.865, NOK: 9.95, SEK: 10.5, DKK: 7, ISK: 127, PLN: 4.14, CZK: 22.9, HUF: 343, RON: 5,
  TRY: 51.6, ILS: 3.31, AED: 3.6725, SAR: 3.75, QAR: 3.64, EGP: 53.9, MAD: 10.3, ZAR: 17.7, KES: 130, NGN: 1403,
  INR: 92.8, CNY: 6.69, HKD: 7.84, TWD: 33.1, JPY: 162, KRW: 1337, SGD: 1.3, MYR: 4.16, THB: 34, VND: 26030, IDR: 18430, PHP: 64.2,
  AUD: 1.54, NZD: 1.86,
};

export class MockExchangeRates implements ExchangeRates {
  async rates(): Promise<RateTable> {
    return { rates: { ...SAMPLE_RATES }, note: 'Approximate exchange rates, saved in December 2026' };
  }
}
