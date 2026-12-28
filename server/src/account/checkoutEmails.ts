/**
 * The emails after a simulated checkout, each one separate: the payment, the whole trip, and one for every part of it.
 * All of them say that they are a test, in the subject and at the top.
 */
import { costOf, FEE_LABEL, priceLines } from '../../../shared/cost.ts';
import { formatDate, formatDuration, formatMoney, MODE_LABEL, placeName, QUOTE_LABEL } from '../../../shared/format.ts';
import { partyOf, partyText } from '../../../shared/party.ts';
import type { Booking, Segment, TripEmail } from '../../../shared/types.ts';
import type { Message } from './mailer.ts';
import { emailCard, emailPage, englishOf, partCard, partOf, partText, rowsTable, TEST_NOTE, TEST_SUBJECT, TEST_WARNING, ticketEmail, type EmailFrame, type Part, type Row } from './ticketEmail.ts';

type Content = Omit<Message, 'to'>;

const bookedParts = (booking: Booking): Segment[] => booking.itinerary.journeys.flatMap((j) => j.segments).filter((s) => s.mode !== 'walk');

const plain = ({ title, about, total, warnings, notes }: EmailFrame, body: string[]) => [title, about, total, ...warnings, '', ...body, '', ...notes].join('\n');

function paymentEmail(booking: Booking, locale: string): Content {
  const { payment, itinerary } = booking;
  if (!payment) throw new Error('This booking has no payment.');
  const amount = formatMoney(payment.amount, locale);
  const zone = itinerary.journeys[0]!.from;
  const rows: Row[] = [
    ['Paid by', booking.traveler?.name ?? ''],
    ['Card', payment.card],
    ['Date', formatDate(payment.at, zone, locale)],
    ['Payment number', payment.id],
  ];
  const lines: Row[] = priceLines(itinerary).map(({ label, amount: money, source }) => [label, `${formatMoney(money, locale)}${source ? ` (${source.toLowerCase()})` : ''}`]);
  const frame: EmailFrame = {
    title: 'Simulated payment confirmed', about: `${itinerary.journeys.length > 1 ? 'Trip' : 'One-way trip'} to ${placeName(itinerary.journeys[0]!.to)}, ${partyText(partyOf(itinerary.request))}`,
    total: `Grand total: ${amount}`, warnings: [TEST_WARNING],
    notes: ['This is not a receipt. Live prices are what the seller asked when you planned the trip. Published rates and estimates can differ from what a driver charges.', `${itinerary.ratesNote}.`],
  };
  return {
    subject: `${TEST_SUBJECT}payment of ${amount} confirmed`,
    text: plain(frame, [...rows, ['', ''] as Row, ...lines, ['Grand total', amount] as Row].map(([label, value]) => (label ? `${label}: ${value}` : ''))),
    html: emailPage(frame, emailCard(rowsTable(rows)) + emailCard(rowsTable([...lines, ['Grand total', amount]]))),
  };
}

function segmentEmail(booking: Booking, segment: Segment, locale: string): Content {
  const { request } = booking.itinerary;
  const record = booking.segments.find((r) => r.segmentId === segment.id)!;
  const part = partOf(segment, record, locale);
  const minutes = Math.round((Date.parse(segment.arriveAt) - Date.parse(segment.departAt)) / 60_000);
  const waits = (segment.flights ?? []).filter((f) => f.layoverMin !== undefined).map((f): Row => ['Change planes', `${f.to.name} (${f.to.code}), ${formatDuration(f.layoverMin!)}`]);
  const detailed: Part = {
    ...part,
    rows: [
      ...part.rows, ...waits,
      ['Takes', formatDuration(minutes)],
      ['Traveller', `${booking.traveler?.name ?? ''}, ${partyText(partyOf(request))}`],
      // The flight's own list of bags is what its price covers.
      ...(segment.facts ?? []).filter((f) => ['Cabin', 'Class', 'Bags', 'Car', 'Seats'].includes(f.label)).map((f): Row => [f.label, f.value]),
      ...(segment.fees ?? []).map((f): Row => [FEE_LABEL[f.kind], formatMoney(f.amount, locale)]),
      ['How it was priced', segment.quote.note],
    ],
  };
  const name = MODE_LABEL[segment.mode];
  const when = formatDate(segment.departAt, segment.from, locale);
  const frame: EmailFrame = {
    title: segment.mode === 'flight' ? `Flight to ${placeName(segment.to)}` : `${name} to ${placeName(segment.to)}`, about: `${when}, from ${placeName(segment.from)}`,
    total: `${formatMoney(costOf(segment), locale)} (${QUOTE_LABEL[segment.quote.kind].toLowerCase()})`, warnings: [TEST_WARNING],
    notes: [TEST_NOTE, 'Times are as planned and local to each place.'],
  };
  return {
    subject: `${TEST_SUBJECT}${name.toLowerCase()} to ${segment.to.kind === 'airport' ? segment.to.code : segment.to.label}, ${when}`,
    text: plain(frame, partText(detailed)), html: emailPage(frame, partCard(detailed)),
  };
}

function contentOf(booking: Booking, { kind, segmentId }: Pick<TripEmail, 'kind' | 'segmentId'>, givenLocale?: string): Content {
  const locale = englishOf(givenLocale);
  if (kind === 'payment') return paymentEmail(booking, locale);
  if (kind === 'ticket') return ticketEmail(booking, givenLocale);
  return segmentEmail(booking, bookedParts(booking).find((s) => s.id === segmentId)!, locale);
}

/** What there is to send for a booking that went through, in order. */
export function emailsFor(booking: Booking, locale?: string): TripEmail[] {
  const wanted: Pick<TripEmail, 'kind' | 'segmentId'>[] = [{ kind: 'payment' }, { kind: 'ticket' }, ...bookedParts(booking).map((s) => ({ kind: 'segment' as const, segmentId: s.id }))];
  return wanted.map((email) => ({ ...email, subject: contentOf(booking, email, locale).subject }));
}

/** Sends the ones that have not gone out, one after the other so that they arrive in order. A failure leaves the rest to try again. */
export async function sendEmails(booking: Booking, to: string, send: (message: Message) => Promise<void>, locale?: string): Promise<void> {
  for (const email of booking.emails ?? []) {
    if (email.sentAt) continue;
    await send({ to, ...contentOf(booking, email, locale) });
    email.sentAt = new Date().toISOString();
  }
}
