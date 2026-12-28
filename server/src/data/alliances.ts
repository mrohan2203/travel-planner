/**
 * Airlines that sell seats on each other's flights, so one ticket can cover a
 * change between them. Two airlines outside any shared group are not joined.
 *
 * Alliance members as of November 2026, listed at
 * https://yourmileagemayvary.com/2026/11/29/airline-alliances/
 * The other groups are airlines with the same owner, or a long-standing partnership.
 */
import type { Offer } from '../../../shared/types.ts';
import { airlineByCode } from './world.ts';

const GROUPS = [
  // Star Alliance
  'A3 AC AI AV AZ BR CA CM ET LH LO LX MS NH NZ OS OU SA SN SQ TG TK TP UA ZH EN 4Y',
  // oneworld
  'AA AS AT AY BA CX FJ HA IB JL MH QF QR RJ UL WY',
  // SkyTeam
  'AF AM AR CI DL GA KE KL KQ ME MF MU RO SK SV UX VN VS',
  'EK FZ',
  'EK QF',
  'SQ TR',
  'AI IX',
  'KE OZ',
];

export const PARTNER_GROUPS: ReadonlySet<string>[] = GROUPS.map(
  (codes) => new Set(codes.split(' ').map(airlineByCode).filter((name) => name !== undefined)),
);

/** True when one ticket can usually cover both airlines. */
export const sellTogether = (a: string, b: string): boolean => a === b || PARTNER_GROUPS.some((group) => group.has(a) && group.has(b));

/** True when the flight after this change may need its own ticket. The source's word counts for more than the usual partners. */
export function separateAt({ flights = [], oneTicket }: Pick<Offer, 'flights' | 'oneTicket'>, change: number): boolean {
  const [a, b] = [flights[change], flights[change + 1]];
  if (oneTicket || !a || !b || a.airline === b.airline) return false;
  return oneTicket === false || !sellTogether(a.airline, b.airline);
}
