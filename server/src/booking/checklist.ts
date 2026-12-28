/**
 * Booking on other sites, one segment at a time: flights and trains first, then the rides. The app
 * opens each site and the traveller reports back, because it has no way to see whether a purchase went through. Nothing
 * here is ever marked as booked by the app itself.
 *
 * bookingAgent.ts does the same job for providers that can be booked directly.
 */
import { randomUUID } from 'node:crypto';
import { partyOf } from '../../../shared/party.ts';
import type { Booking, HeldBooking, Itinerary, Segment, SegmentBooking, SegmentReport } from '../../../shared/types.ts';
import { convert, groupByCurrency, sum } from '../util/money.ts';
import { withoutFlightLists } from '../planner/journeys.ts';
import { segmentsOf } from './bookingAgent.ts';
import { bookingLinks, type LinkOptions } from './bookingLinks.ts';

/**
 * Seats on a flight or train can sell out or go up in price, and a ride is no
 * use without them. A cab or a bus can be had on the day.
 */
const sellsOut = (s: Segment) => s.mode === 'flight' || s.mode === 'train';
export const inBookingOrder = (segments: Segment[]): Segment[] => [...segments.filter(sellsOut), ...segments.filter((s) => !sellsOut(s))];

export function openChecklist({ held = [], ...planned }: Itinerary, given: LinkOptions = {}): Booking {
  const itinerary = withoutFlightLists(planned);
  const options = { ...given, party: partyOf(itinerary.request) };
  const kept = new Set<HeldBooking>();
  const record = (s: Segment): SegmentBooking => {
    const base = { segmentId: s.id, provider: s.provider, attempts: 0, links: bookingLinks(s, options) };
    if (s.mode === 'walk') return { ...base, status: 'not_required' };
    const before = held.find((h) => !kept.has(h) && isSameBooking(h.segment, s));
    if (!before) return { ...base, status: 'to_book' };
    kept.add(before);
    return { ...base, status: 'marked_booked', fare: before.paid ?? before.segment.fare, ...(before.paid ? { paid: before.paid } : {}), ...(before.reference ? { confirmationId: before.reference } : {}) };
  };
  const booking: Booking = {
    id: randomUUID(),
    itineraryId: itinerary.id,
    createdAt: new Date().toISOString(),
    mode: 'links',
    status: 'awaiting_traveler',
    itinerary,
    segments: inBookingOrder(segmentsOf(itinerary)).map(record),
    totalFare: { amountMinor: 0, currency: itinerary.request.currency },
    chargedByCurrency: [],
  };
  const leftovers = held.filter((h) => !kept.has(h));
  if (leftovers.length) booking.leftovers = leftovers;
  settle(booking);
  return booking;
}

/** The same service at the same time. A cab company is the same service all day, so the time matters. */
const isSameBooking = (a: Segment, b: Segment) => a.serviceKey === b.serviceKey && a.departAt === b.departAt;

/** The records are in the order to book them, so this is the only one that can be booked now. */
export const currentStep = (booking: Booking): SegmentBooking | undefined => booking.segments.find((r) => r.status === 'to_book');

/** The page that booking this itinerary starts on. Undefined when nothing is left to book. */
export function firstSite(itinerary: Itinerary, options: LinkOptions = {}): Itinerary['firstSite'] {
  const step = currentStep(openChecklist(itinerary, options));
  const mode = segmentsOf(itinerary).find((s) => s.id === step?.segmentId)?.mode;
  return step?.links?.[0] && mode ? { ...step.links[0], mode } : undefined;
}

/** What the traveller still has booked, to carry over to a new plan. */
export function heldBookings(booking: Booking): HeldBooking[] {
  const segments = new Map(segmentsOf(booking.itinerary).map((s) => [s.id, s]));
  return [
    ...(booking.leftovers ?? []).filter((h) => !h.cancelled),
    ...booking.segments.filter((r) => r.status === 'to_cancel' || r.status === 'marked_booked').map((r): HeldBooking => ({
      segment: segments.get(r.segmentId)!, site: r.links?.[0]?.site, ...(r.confirmationId ? { reference: r.confirmationId } : {}), ...(r.paid ? { paid: r.paid } : {}),
    })),
  ];
}

/** Records what the traveller says happened. Returns false when it does not fit the segment's status. */
export function reportSegment(booking: Booking, segmentId: string, { outcome, reference, paid }: SegmentReport): boolean {
  const leftover = booking.leftovers?.find((h) => h.segment.id === segmentId);
  if (leftover) {
    if (outcome !== 'cancelled' && outcome !== 'undo') return false;
    leftover.cancelled = outcome === 'cancelled';
    return true;
  }
  const record = booking.segments.find((r) => r.segmentId === segmentId);
  const segment = segmentsOf(booking.itinerary).find((s) => s.id === segmentId);
  if (!record || !segment || record.status === 'not_required') return false;
  // The button for a later step is not shown, so a report on one comes from a page that is out of date.
  if (record.status === 'to_book' && record !== currentStep(booking)) return false;
  const others = booking.segments.filter((r) => r !== record);

  if (outcome === 'booked' && (record.status === 'to_book' || record.status === 'marked_booked')) {
    record.status = 'marked_booked';
    record.confirmationId = reference || undefined;
    record.paid = paid;
    record.fare = paid ?? segment.fare;
  } else if (outcome === 'unavailable' && record.status === 'to_book') {
    // One missing part breaks the trip, so stop here and point out what may need cancelling.
    record.status = 'failed';
    booking.failure = { segmentId, message: `${segment.serviceName} was not available.` };
    for (const other of others) {
      if (other.status === 'marked_booked') other.status = 'to_cancel';
      if (other.status === 'to_book') other.status = 'skipped';
    }
  } else if (outcome === 'cancelled' && record.status === 'to_cancel') {
    record.status = 'cancelled';
  } else if (outcome === 'undo' && record.status === 'marked_booked') {
    record.status = 'to_book';
    delete record.confirmationId;
    delete record.fare;
    delete record.paid;
  } else if (outcome === 'undo' && record.status === 'failed') {
    record.status = 'to_book';
    delete booking.failure;
    for (const other of others) {
      if (other.status === 'to_cancel') other.status = 'marked_booked';
      if (other.status === 'skipped' || other.status === 'cancelled') other.status = 'to_book';
    }
  } else {
    return false;
  }
  settle(booking);
  return true;
}

function settle(booking: Booking): void {
  const has = (status: Booking['segments'][number]['status']) => booking.segments.some((r) => r.status === status);
  if (booking.failure) booking.status = has('to_cancel') ? 'needs_attention' : 'rolled_back';
  else booking.status = has('to_book') ? 'awaiting_traveler' : 'marked_booked';

  // What the traveller paid where they said so, and the app's own price elsewhere.
  const { currency } = booking.itinerary.request;
  const held = booking.segments.filter((r) => r.fare && (r.status === 'marked_booked' || r.status === 'to_cancel'));
  const segments = new Map(segmentsOf(booking.itinerary).map((s) => [s.id, s]));
  booking.totalFare = sum(held.flatMap((r) => [
    convert(r.fare!, currency, booking.itinerary.rates), ...(r.paid ? [] : segments.get(r.segmentId)?.fees ?? []).map((f) => f.amount),
  ]), currency);
  booking.chargedByCurrency = groupByCurrency(held.map((r) => r.fare!));
}
