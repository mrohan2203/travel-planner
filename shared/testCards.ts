/**
 * The only cards the simulated checkout takes. They are the test numbers that payment companies publish, and no bank
 * has issued them. The browser checks what is typed against this list and sends the server the `id` alone, so a real
 * card number typed by mistake never leaves the page.
 */
export interface TestCard {
  id: string;
  brand: string;
  number: string;
  outcome: 'approved' | 'declined';
}

export const TEST_CARDS = [
  { id: 'visa-approved', brand: 'Visa', number: '4242424242424242', outcome: 'approved' },
  { id: 'mastercard-approved', brand: 'Mastercard', number: '5555555555554444', outcome: 'approved' },
  { id: 'visa-declined', brand: 'Visa', number: '4000000000000002', outcome: 'declined' },
] as const satisfies TestCard[];
export type TestCardId = (typeof TEST_CARDS)[number]['id'];
export const TEST_CARD_IDS = TEST_CARDS.map((c) => c.id) as [TestCardId, ...TestCardId[]];

/** Such as "Visa test card ending 4242". */
export const cardName = ({ brand, number }: TestCard) => `${brand} test card ending ${number.slice(-4)}`;
/** In groups of four, as on a card. */
export const spaced = (number: string) => number.replace(/\D/g, '').slice(0, 19).replace(/(\d{4})(?=\d)/g, '$1 ');

export interface TypedCard {
  number: string;
  /** MM/YY */
  expiry: string;
  code: string;
}
export type CardProblems = Partial<Record<keyof TypedCard, string>>;

/** Checks a card the way a payment page would, and then that it is a test card. */
export function readCard({ number, expiry, code }: TypedCard, now = new Date()): { card: TestCard & { id: TestCardId } } | { problems: CardProblems } {
  const problems: CardProblems = {};
  const digits = number.replace(/\D/g, '');
  const card = TEST_CARDS.find((c) => c.number === digits);
  if (!card) problems.number = digits ? 'Only the test cards listed here work. Do not type a real card.' : 'Enter a test card number.';
  const [, month, year] = /^\s*(0[1-9]|1[0-2])\s*\/\s*(\d{2})\s*$/.exec(expiry) ?? [];
  // A card works until the end of its month.
  if (!month || !year) problems.expiry = 'Enter the expiry as MM/YY.';
  else if (new Date(2000 + Number(year), Number(month), 1) <= now) problems.expiry = 'That date has passed. Use any later one.';
  if (!/^\d{3}$/.test(code.trim())) problems.code = 'Enter any 3 digits.';
  return card && !Object.keys(problems).length ? { card } : { problems };
}
