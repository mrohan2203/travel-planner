/** Daily exchange rates from two free sources that need no key. */
import type { ExchangeRates, RateTable } from '../types.ts';

const HOUR = 3_600_000;
const KEEP_MS = 12 * HOUR;
/** After a failure, use the saved rates for a while before trying again. */
const RETRY_MS = HOUR / 6;

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response.json();
}

/** Central bank rates, collected by Frankfurter. */
async function frankfurter(): Promise<RateTable> {
  const rows = (await getJson('https://api.frankfurter.dev/v2/rates?base=USD')) as { date: string; quote: string; rate: number }[];
  const date = rows.map((r) => r.date).sort().at(-1);
  return { rates: Object.fromEntries(rows.map((r) => [r.quote, r.rate])), note: `Exchange rates from Frankfurter, ${date}`, link: 'https://frankfurter.dev' };
}

/** Its free tier asks for a visible link back, which the booking panel shows. */
async function openExchangeRateApi(): Promise<RateTable> {
  const body = (await getJson('https://open.er-api.com/v6/latest/USD')) as { rates: Record<string, number>; time_last_update_unix: number };
  const date = new Date(body.time_last_update_unix * 1000).toISOString().slice(0, 10);
  return { rates: body.rates, note: `Rates by Exchange Rate API, ${date}`, link: 'https://www.exchangerate-api.com' };
}

export class LiveExchangeRates implements ExchangeRates {
  private readonly saved: ExchangeRates;
  private current?: { until: number; table: Promise<RateTable> };

  /** `saved` fills in when both sources fail, and for any currency they lack. */
  constructor(saved: ExchangeRates) {
    this.saved = saved;
  }

  rates(): Promise<RateTable> {
    if (!this.current || Date.now() >= this.current.until) {
      this.current = { until: Date.now() + KEEP_MS, table: this.load() };
    }
    return this.current.table;
  }

  private async load(): Promise<RateTable> {
    const saved = await this.saved.rates();
    for (const load of [frankfurter, openExchangeRateApi]) {
      try {
        const { rates, ...source } = await load();
        const usable = Object.fromEntries(Object.entries(rates).filter(([, rate]) => Number.isFinite(rate) && rate > 0));
        if (!usable.EUR) throw new Error('the answer had no euro rate');
        return { rates: { ...saved.rates, ...usable, USD: 1 }, ...source };
      } catch (error) {
        console.warn(`Exchange rates: ${(error as Error).message}`);
      }
    }
    if (this.current) this.current.until = Date.now() + RETRY_MS;
    return saved;
  }
}
