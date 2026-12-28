/** The helper's ready answers. They are worked out from the trip on screen, so they need no key and send nothing. */
import { costOf, recheckedOn, wholeTrip } from '../../shared/cost.ts';
import { partyOf, partyText } from '../../shared/party.ts';
import type { Booking, Itinerary, Money, Segment } from '../../shared/types.ts';
import { clockDate, clockTime, formatDuration, formatMoney, formatTime, MODE_LABEL, placeName } from './format.ts';

export type TipAction =
  | { kind: 'flight'; optionId: string; label: string }
  | { kind: 'switch'; segmentId: string; label: string }
  | { kind: 'check'; segmentId: string; label: string };
export interface Tip {
  title: string;
  /** Short facts under the title. */
  facts?: string[];
  action?: TipAction;
}

const less = (a: Money, b: Money): Money => ({ currency: a.currency, amountMinor: a.amountMinor - b.amountMinor });
const flightOf = (segments: Segment[]) => segments.find((s) => s.mode === 'flight');
const numbers = (s: Segment) => s.flights?.map((f) => f.number ?? f.airline).join(', ') ?? s.serviceName;
const MOST_TIPS = 4;

/** Changes that lower the total, the biggest saving first. */
export function cheaper({ journeys }: Itinerary): Tip[] {
  const found: { saves: Money; tip: Tip }[] = [];
  for (const { segments, flightOptions = [], flightOptionId } of journeys) {
    const now = wholeTrip(segments);
    const using = flightOf(segments);
    for (const option of flightOptions) {
      const flight = flightOf(option.segments);
      // An estimate is not on sale, so it is no way to save on a live price.
      if (option.id === flightOptionId || !flight || (flight.quote.kind === 'estimate' && using?.quote.kind !== 'estimate')) continue;
      const other = wholeTrip(option.segments);
      const saves = less(now.money, other.money);
      if (saves.amountMinor <= 0) continue;
      const longer = other.minutes - now.minutes;
      found.push({ saves, tip: {
        title: `Save ${formatMoney(saves)} with ${numbers(flight)}`,
        facts: [longer > 0 ? `${formatDuration(longer)} longer` : longer < 0 ? `${formatDuration(-longer)} shorter` : 'Same time', stops(flight), ...(flight.quote.kind === 'estimate' ? ['Estimate'] : [])],
        action: { kind: 'flight', optionId: option.id, label: 'Use this flight' },
      } });
    }
    for (const s of segments) {
      if (!s.alternative) continue;
      const saves = less(costOf(s), costOf(s.alternative));
      if (saves.amountMinor <= 0) continue;
      const longer = s.alternative.durationMin - s.durationMin;
      found.push({ saves, tip: {
        title: `Save ${formatMoney(saves)} with ${MODE_LABEL[s.alternative.mode].toLowerCase()} to ${placeName(s.to)}`,
        facts: [longer > 0 ? `${formatDuration(longer)} longer` : `${formatDuration(-longer)} shorter`],
        action: { kind: 'switch', segmentId: s.id, label: `Switch to ${MODE_LABEL[s.alternative.mode].toLowerCase()}` },
      } });
    }
  }
  if (!found.length) return [{ title: 'This is already the cheapest of the flights and rides found', facts: ['Another day may cost less'] }];
  return found.sort((a, b) => b.saves.amountMinor - a.saves.amountMinor).slice(0, MOST_TIPS).map(({ tip }) => tip);
}

const stops = (s: Segment) => { const n = (s.flights?.length ?? 1) - 1; return n ? `${n} ${n === 1 ? 'change' : 'changes'}` : 'Direct'; };

/** What could spoil the trip, the most serious first. */
export function risks({ journeys }: Itinerary): Tip[] {
  const tips: Tip[] = [];
  for (const j of journeys) {
    const flights = j.segments.filter((s) => s.mode === 'flight');
    for (const c of j.lateChecks ?? []) if (c.tight) {
      tips.push({ title: `Little time to spare: ${c.label}`, facts: [c.spareMin > 0 ? `${formatDuration(c.spareMin)} spare` : 'No spare time', ...(j.backup ? [`Next flight if you miss it: ${j.backup.serviceName}, ${formatTime(j.backup.departAt, j.backup.from)}`] : [])] });
    }
    for (const f of flights) {
      for (const s of f.stops ?? []) {
        if (s.separateTickets) tips.push({ title: `${numbers(f)} may be on separate tickets, changing in ${s.airport}`, facts: ['A missed connection may not be rebooked for you', 'Bags may have to be collected and checked in again'] });
        if (s.overnight) tips.push({ title: `Night at the airport in ${s.airport}`, facts: [`${formatDuration(s.minutes)} wait`] });
        if (s.border) tips.push({ title: `Check transit rules for ${s.country}`, facts: [s.border.link.label] });
      }
      if (f.entry) tips.push({ title: `Check entry rules for ${placeName(f.to)}`, facts: [f.entry.link.label] });
      if (f.quote.kind === 'estimate') tips.push({ title: `The price of ${numbers(f)} is an estimate`, facts: ['It may not be on sale that day'] });
      if (f.bagsMissing) tips.push({ title: `Your bags are not in the price of ${numbers(f)}`, facts: ['Add them on the booking site'] });
    }
  }
  return tips.length ? tips : [{ title: 'Nothing stands out', facts: ['No tight changes', 'No separate tickets', 'Check in and passport times are in the plan'] }];
}

/** What the airline must do if it cancels or runs very late, and how else to get there. */
export function ifCancelled({ journeys }: Itinerary): Tip[] {
  const tips = journeys.flatMap((j): Tip[] => {
    const flights = j.segments.filter((s) => s.mode === 'flight');
    return [
      ...flights.flatMap((f) => (f.rights ?? []).map((r): Tip => ({
        title: `${r.law === 'Canada' ? 'Canadian' : r.law} rules cover ${r.onlyFor?.join(', ') ?? numbers(f)}`,
        facts: [
          ...r.pays.map((p) => `${formatDuration(p.lateMin)} late: ${formatMoney(p.amount)} each`),
          ...(r.refundAfterMin === undefined ? [] : [`Cancelled, or ${formatDuration(r.refundAfterMin)} late: a refund if you do not travel`]),
          ...(r.pays.length ? ['Not for causes outside the airline’s control'] : []), r.link.label,
        ],
      }))),
      ...flights.filter((f) => f.rights && !f.rights.length).map((f): Tip => ({ title: `No set payment found for ${numbers(f)}`, facts: ['Read the airline’s terms before you book'] })),
      ...(j.backup ? [{ title: `Next flight: ${j.backup.serviceName}`, facts: [`${formatTime(j.backup.departAt, j.backup.from)} from ${placeName(j.backup.from)}`, `${formatMoney(j.backup.fareInDisplayCurrency)} if you buy it yourself`, 'Ask the airline to move you first'] }] : []),
    ];
  });
  return tips.length ? tips : [{ title: 'There is no flight in this trip', facts: ['Ask the train or bus company about its own rules'] }];
}

/** What to have ready for a flight, as its site asks for it. */
const flightDetails = (s: Segment): string[] => (s.flights ?? []).map((f) => `${f.number ?? f.airline}: ${f.from.code} to ${f.to.code}, ${clockDate(f.departLocal)}, ${clockTime(f.departLocal)}`);

export function nextStep(trip: { itinerary: Itinerary } | { booking: Booking }): Tip[] {
  if ('itinerary' in trip) {
    const { itinerary } = trip;
    const first = itinerary.firstSite;
    return [
      { title: first ? `Book the ${MODE_LABEL[first.mode].toLowerCase()} first, on ${first.site}` : 'Choose your flights and rides', facts: ['Flights and trains can sell out, so rides come after', 'You pay on each site, not here'] },
      ...itinerary.journeys.flatMap((j) => j.segments.filter((s) => s.mode === 'flight')).map((s) => ({ title: 'Compare these with what the site shows', facts: [...flightDetails(s), partyText(partyOf(itinerary.request)), formatMoney(costOf(s))] })),
    ];
  }
  const { booking } = trip;
  if (booking.failure) return [{ title: 'Look for another plan before you cancel anything', facts: ['Press Find another option', 'It keeps what you booked where it can'] }];
  const record = booking.segments.find((r) => r.status === 'to_book');
  const segment = booking.itinerary.journeys.flatMap((j) => j.segments).find((s) => s.id === record?.segmentId);
  if (!record || !segment) return [{ title: 'Every part is marked as booked', facts: ['Check that each site sent a confirmation', 'Open trip day when you leave'] }];
  const site = record.links?.[0]?.site;
  const checkable = recheckedOn(segment);
  return [{
    title: `${MODE_LABEL[segment.mode]}${site ? ` on ${site}` : ''}`,
    facts: [
      ...(segment.mode === 'flight' ? flightDetails(segment) : [`${placeName(segment.from)} to ${placeName(segment.to)}`, formatTime(segment.departAt, segment.from)]),
      partyText(partyOf(booking.itinerary.request)), `Expect ${formatMoney(costOf(segment))}`,
      ...(segment.mode === 'flight' ? ['Names as in the passport or ID', 'Do not pay if the flight number or date differs'] : []),
    ],
    ...(checkable ? { action: { kind: 'check', segmentId: segment.id, label: `Check the ${checkable} price now` } } : {}),
  }];
}
