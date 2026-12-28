/** Looks up the flight prices of watched trips again, and emails people when theirs has dropped. */
import { goesTo, legsOf } from '../../../shared/trip.ts';
import { partyOf, partyText } from '../../../shared/party.ts';
import { clockDate, formatMoney } from '../../../shared/format.ts';
import type { Itinerary, Money, TripRequest } from '../../../shared/types.ts';
import type { TripPlanner } from '../planner/tripPlanner.ts';
import { sum } from '../util/money.ts';
import type { Accounts, OpenWatch } from './accounts.ts';
import type { Mailer, Message } from './mailer.ts';

const HOUR = 3_600_000;
/** An email goes out when the price is this much below the last one that was sent. */
export const DROP_SHARE = 0.05;
/** The daily check runs at about the same time each day, not to the minute. */
const DAILY_MS = 20 * HOUR;
/** Opening the page looks again sooner than that. */
const ON_VISIT_MS = 6 * HOUR;
const MOST_ON_VISIT = 2;

/** The lowest live fare of each journey, added up. Undefined when one of them has none, because an estimate is not worth watching. */
export function lowestFlights({ journeys, request }: Pick<Itinerary, 'journeys' | 'request'>): Money | undefined {
  const lowest = journeys.filter((j) => j.segments.some((s) => s.mode === 'flight')).map((j) => {
    const live = (j.flightList ?? []).filter((f) => f.quote.kind === 'live').map((f) => f.fareInDisplayCurrency);
    return live.length ? live.reduce((a, b) => (b.amountMinor < a.amountMinor ? b : a)) : undefined;
  });
  return lowest.length && lowest.every((m) => m !== undefined) ? sum(lowest, request.currency) : undefined;
}

export interface WatchTools {
  accounts: Accounts;
  planner: TripPlanner;
  /** Emails go out only through a real mail server. */
  mailer?: Mailer;
}

async function checkOne(watch: OpenWatch, { accounts, planner, mailer }: WatchTools): Promise<void> {
  // Several copies of the server can check at once.
  if (!await accounts.takeWatch(watch)) return;
  const now = lowestFlights(await planner.plan(watch.request, [], { backups: false }));
  if (!now) return;
  const dropped = now.amountMinor <= watch.told.amountMinor * (1 - DROP_SHARE);
  let { told } = watch;
  if (dropped && mailer && watch.user.confirmed) {
    await mailer.send({ to: watch.user.email, ...dropEmail(watch.request, watch.told, now) });
    told = now;
  }
  await accounts.priceWatch(watch.id, now, told);
}

async function checkAll(due: OpenWatch[], tools: WatchTools, until: number): Promise<number> {
  let checked = 0;
  // One at a time, because the free flight source fails more when it is busy.
  for (const watch of due) {
    if (Date.now() > until) break;
    await checkOne(watch, tools).then(() => { checked++; }, (error: unknown) => console.error(`A watched price could not be checked. ${(error as Error).message}`));
  }
  return checked;
}

/** The daily round. Whatever does not fit in the time is first in line the next day. */
export const checkDaily = async (tools: WatchTools, workMs: number): Promise<number> =>
  checkAll(await tools.accounts.dueWatches(Date.now() - DAILY_MS, 100), tools, Date.now() + workMs);

/** For someone who opens their list. */
export const checkOnVisit = async (tools: WatchTools, userId: string): Promise<number> =>
  checkAll(await tools.accounts.dueWatches(Date.now() - ON_VISIT_MS, MOST_ON_VISIT, userId), tools, Date.now() + 25_000);

export function dropEmail(request: TripRequest, before: Money, now: Money): Pick<Message, 'subject' | 'text'> {
  const [name, locale] = [`${request.origin.label} to ${goesTo(request)}`, 'en'];
  const days = legsOf(request).map((leg) => clockDate(`${leg.departDate}T12:00`, locale)).join(', ');
  return {
    // A line break in a place name must not reach the header.
    subject: `Flights now ${formatMoney(now, locale)}: ${name}`.replace(/\s+/g, ' ').slice(0, 150),
    text: [
      `The lowest flight price for your trip is now ${formatMoney(now, locale)}. It was ${formatMoney(before, locale)}.`, '',
      name, days, partyText(partyOf(request)), '',
      'Prices change quickly, so check it before you count on it. Open Door to Door, go to My trips and press See flights.', '',
      'You get this because you track the price of this trip. To stop, press Stop tracking in My trips.',
    ].join('\n'),
  };
}
