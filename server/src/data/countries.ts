/** Local currency and a rough price level (1 = United States) for the sample fares. */
const TABLE: Record<string, [currency: string, priceLevel: number]> = {
  US: ['USD', 1], CA: ['CAD', 0.9], MX: ['MXN', 0.45], BR: ['BRL', 0.4], AR: ['USD', 0.4], CL: ['CLP', 0.5], CO: ['COP', 0.35], PE: ['PEN', 0.4],
  GB: ['GBP', 1.1], IE: ['EUR', 1.05], FR: ['EUR', 0.95], DE: ['EUR', 1], NL: ['EUR', 1.05], BE: ['EUR', 0.95], LU: ['EUR', 1], ES: ['EUR', 0.7],
  PT: ['EUR', 0.6], IT: ['EUR', 0.8], AT: ['EUR', 0.95], GR: ['EUR', 0.6], FI: ['EUR', 1], SK: ['EUR', 0.6], SI: ['EUR', 0.65], HR: ['EUR', 0.6],
  EE: ['EUR', 0.6], LV: ['EUR', 0.55], LT: ['EUR', 0.55], MT: ['EUR', 0.7], CY: ['EUR', 0.7],
  CH: ['CHF', 1.6], NO: ['NOK', 1.4], SE: ['SEK', 1.1], DK: ['DKK', 1.3], IS: ['ISK', 1.3], PL: ['PLN', 0.5], CZ: ['CZK', 0.55], HU: ['HUF', 0.45], RO: ['RON', 0.4],
  TR: ['TRY', 0.35], IL: ['ILS', 0.95], AE: ['AED', 0.55], SA: ['SAR', 0.5], QA: ['QAR', 0.55], EG: ['EGP', 0.15], MA: ['MAD', 0.3], ZA: ['ZAR', 0.4],
  KE: ['KES', 0.35], NG: ['NGN', 0.25], IN: ['INR', 0.22], CN: ['CNY', 0.4], HK: ['HKD', 0.65], TW: ['TWD', 0.5], JP: ['JPY', 0.95], KR: ['KRW', 0.6],
  SG: ['SGD', 0.75], MY: ['MYR', 0.3], TH: ['THB', 0.3], VN: ['VND', 0.2], ID: ['IDR', 0.22], PH: ['PHP', 0.25], AU: ['AUD', 1], NZ: ['NZD', 0.95],
};

const DEFAULT: [string, number] = ['USD', 0.5];

export const currencyOf = (countryCode: string): string => (TABLE[countryCode] ?? DEFAULT)[0];
export const priceLevelOf = (countryCode: string): number => (TABLE[countryCode] ?? DEFAULT)[1];

/** Currencies offered as the display currency. */
export const DISPLAY_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'AUD', 'CAD', 'SGD', 'CHF', 'AED'];
