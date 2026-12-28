import type { Money } from '../../../shared/types.ts';

const DECIMALS: Record<string, number> = {};

/** Yen has no minor unit, dinars have three digits, most currencies have two. */
export function decimalsOf(currency: string): number {
  return (DECIMALS[currency] ??= new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!);
}

export function money(amount: number, currency: string): Money {
  return { amountMinor: Math.round(amount * 10 ** decimalsOf(currency)), currency };
}

export function sum(items: Money[], currency: string): Money {
  let amountMinor = 0;
  for (const item of items) {
    if (item.currency !== currency) throw new Error(`Cannot add ${item.currency} to ${currency} without converting.`);
    amountMinor += item.amountMinor;
  }
  return { amountMinor, currency };
}

/** rates: units of each currency per 1 USD. */
export function convert(m: Money, currency: string, rates: Record<string, number>): Money {
  if (m.currency === currency) return m;
  const from = rates[m.currency];
  const to = rates[currency];
  if (!from || !to) throw new Error(`No exchange rate from ${m.currency} to ${currency}.`);
  return money((m.amountMinor / 10 ** decimalsOf(m.currency) / from) * to, currency);
}

export function groupByCurrency(items: Money[]): Money[] {
  const totals = new Map<string, number>();
  for (const m of items) totals.set(m.currency, (totals.get(m.currency) ?? 0) + m.amountMinor);
  return [...totals].map(([currency, amountMinor]) => ({ currency, amountMinor }));
}
