/** What the airline would owe for a delay, from the rules that cover a flight. */
import type { Money, PassengerRight, RunningStatus, Segment } from './types.ts';
import { delayKey, type Running } from './tripDay.ts';

/** The most a rule can pay. Undefined when it sets no payment. */
export const mostPaid = ({ pays }: PassengerRight): Money | undefined => pays.at(-1)?.amount;

export interface Owed {
  right: PassengerRight;
  /** What each traveller may claim now. */
  amount?: Money;
  /** True when the traveller may give up the trip and have the ticket refunded. */
  refund: boolean;
}

/** What may be due for a flight as it is running now. Empty while nothing is. */
export function owedNow({ id, flights = [], rights = [] }: Segment, running: Running): Owed[] {
  const legs = flights.map((flight, i) => ({ number: flight.number, status: running[delayKey(id, i)] }));
  return rights.flatMap((right): Owed[] => {
    // On one ticket, what counts is when the traveller reaches the last airport.
    const counted = right.onlyFor ? legs.filter((l) => l.number && right.onlyFor!.includes(l.number)) : legs.slice(-1);
    const covered = right.onlyFor ? counted : legs;
    const late = Math.max(0, ...counted.map(({ status }: { status?: RunningStatus }) => status?.arriveLate ?? 0));
    const cancelled = covered.some((l) => l.status?.cancelled);
    const amount = cancelled ? mostPaid(right) : right.pays.findLast((p) => late >= p.lateMin)?.amount;
    const refund = right.refundAfterMin !== undefined && (cancelled || late >= right.refundAfterMin);
    return amount || refund ? [{ right, ...(amount ? { amount } : {}), refund }] : [];
  });
}
