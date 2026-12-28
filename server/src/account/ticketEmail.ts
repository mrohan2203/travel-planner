/** The whole trip on one ticket: every part in order, with its times, reference and price. */
import { partyOf, partyText } from '../../../shared/party.ts';
import { clockDate, clockTime, formatDate, formatMoney, formatTime, formatTotal, MODE_LABEL, placeName, QUOTE_LABEL } from '../../../shared/format.ts';
import { toCalendar } from '../../../shared/share.ts';
import { goesTo, journeyName } from '../../../shared/trip.ts';
import type { Booking, Journey, Segment, SegmentBooking } from '../../../shared/types.ts';
import type { Message } from './mailer.ts';

type Row = [label: string, value: string];
interface Part {
  title: string;
  service: string;
  status: { text: string; tone: 'good' | 'bad' | 'plain' };
  rows: Row[];
  reference?: string;
}

const isBooked = (r: SegmentBooking) => r.status === 'marked_booked' || r.status === 'confirmed';

/** The email is in English, so other languages get dates in English too. */
const englishOf = (locale?: string) => {
  try {
    return locale && /^en\b/i.test(locale) ? Intl.getCanonicalLocales(locale)[0]! : 'en-GB';
  } catch {
    return 'en-GB';
  }
};

const escaped = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function partOf(s: Segment, record: SegmentBooking, locale: string): Part {
  const at = (iso: string, place: Segment['from']) => `${formatTime(iso, place, locale)}, ${formatDate(iso, place, locale)}`;
  const booked = isBooked(record);
  const price = record.paid ?? s.fareInDisplayCurrency;
  return {
    title: MODE_LABEL[s.mode],
    service: s.mode === 'walk' ? '' : s.serviceName,
    status: s.mode === 'walk' ? { text: '', tone: 'plain' }
      : booked ? { text: s.mode === 'transit' ? 'Sorted' : 'Booked', tone: 'good' } : { text: 'Not booked yet', tone: 'bad' },
    rows: [
      ['Leaves', `${at(s.departAt, s.from)}\n${placeName(s.from)}`],
      ['Arrives', `${at(s.arriveAt, s.to)}\n${placeName(s.to)}`],
      ...(s.flights && s.flights.length > 1 ? s.flights : []).map((f, i): Row => [
        `Flight ${i + 1}`,
        `${f.airline}${f.number ? ` ${f.number}` : ''}, ${f.from.code} to ${f.to.code}\n${clockTime(f.departLocal, locale)}, ${clockDate(f.departLocal, locale)} to ${clockTime(f.arriveLocal, locale)}, ${clockDate(f.arriveLocal, locale)}`,
      ]),
      ...(s.mode === 'walk' ? [] : [[record.paid ? 'You paid' : 'Price', `${formatMoney(price, locale)}${record.paid ? '' : ` (${QUOTE_LABEL[s.quote.kind].toLowerCase()})`}`] satisfies Row]),
    ],
    ...(booked && record.confirmationId ? { reference: record.confirmationId } : {}),
  };
}

export function ticketEmail(booking: Booking, givenLocale?: string): Omit<Message, 'to'> {
  const locale = englishOf(givenLocale);
  const { itinerary } = booking;
  const records = new Map(booking.segments.map((r) => [r.segmentId, r]));
  const journeys = itinerary.journeys.map((journey) => ({ journey, parts: journey.segments.map((s) => partOf(s, records.get(s.id)!, locale)) }));
  const [first] = itinerary.journeys as [Journey];
  const last = itinerary.journeys.at(-1)!;
  const needed = booking.segments.filter((r) => r.status !== 'not_required');
  const missing = needed.filter((r) => !isBooked(r)).length;
  const unpaid = needed.some((r) => isBooked(r) && !r.paid);
  const simulated = booking.mode !== 'links';

  const title = `${placeName(first.from)} to ${itinerary.request.more ? goesTo(itinerary.request) : placeName(first.to)}`;
  const dates = itinerary.journeys.length > 1
    ? `${formatDate(first.departAt, first.from, locale)} to ${formatDate(last.arriveAt, last.to, locale)}` : formatDate(first.departAt, first.from, locale);
  const about = `${dates}, ${partyText(partyOf(itinerary.request))}`;
  const total = missing === needed.length
    ? `Planned total: ${formatTotal(itinerary.totalFare, itinerary.journeys.flatMap((j) => j.segments), locale)}`
    : `${missing ? 'Booked so far' : 'Total'}: ${formatMoney(booking.totalFare, locale)}`;
  const warnings = [
    ...(simulated ? ['This was a test booking. No tickets were bought.'] : []),
    ...(missing ? [`${missing === 1 ? 'One part is' : `${missing} parts are`} not booked yet.`] : []),
  ];
  const leftovers = (booking.leftovers ?? []).filter((h) => !h.cancelled)
    .map(({ segment: s, reference }) => `${MODE_LABEL[s.mode]}, ${s.serviceName}, ${formatDate(s.departAt, s.from, locale)}${reference ? `, reference ${reference}` : ''}`);
  const notes = [
    'This is a summary of your trip. To travel, use the ticket or boarding pass that each company sent you.',
    ...(simulated || missing === needed.length ? [] : [unpaid ? 'References are as you typed them. Where you typed no price, the total uses the app’s own.' : 'References and prices are as you typed them.']),
    'Times are as planned and local to each place. Check them with each company before you set off.',
  ];
  const heading = (j: Journey) => (itinerary.journeys.length > 1 ? `${itinerary.request.tripType === 'multi-city' ? journeyName(j.direction, itinerary.request) : j.direction === 'outbound' ? 'Going' : 'Coming back'}, ${formatDate(j.departAt, j.from, locale)}` : 'Your trip');

  const text = [
    title, about, total, ...warnings, '',
    ...journeys.flatMap(({ journey, parts }) => [
      heading(journey).toUpperCase(), '',
      ...parts.flatMap((p, i) => [
        `${i + 1}. ${p.title}${p.service && `: ${p.service}`}${p.status.text && ` (${p.status.text.toLowerCase()})`}`,
        ...(p.reference ? [`   Reference: ${p.reference}`] : []),
        ...p.rows.map(([label, value]) => `   ${label}: ${value.replace('\n', ', ')}`), '',
      ]),
    ]),
    ...(leftovers.length ? ['STILL BOOKED, BUT NOT PART OF THIS TRIP', ...leftovers.map((l) => `- ${l}`), ''] : []),
    ...notes,
  ].join('\n');

  // Mail apps ignore most of CSS, so this is built from tables with the styles on each cell.
  const lines = (value: string) => escaped(value).replace('\n', '<br>');
  const tone = { good: '#0d7a4f', bad: '#b3261e', plain: '#59616e' };
  const card = (p: Part) => `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border:1px solid #e1e4e9;border-radius:8px;border-collapse:separate">
        <tr><td style="padding:16px 18px">
          <p style="margin:0;font-size:17px"><b>${p.title}</b>${p.service && ` ${escaped(p.service)}`}</p>
          ${p.status.text && `<p style="margin:2px 0 0;font-weight:600;color:${tone[p.status.tone]}">${p.status.text}</p>`}
          ${p.reference ? `<p style="margin:12px 0 0;padding:10px 14px;background:#eef2fd;border-radius:6px">Reference<br><b style="font-size:20px;font-family:Menlo,Consolas,monospace">${escaped(p.reference)}</b></p>` : ''}
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:8px">${p.rows.map(([label, value]) => `
            <tr><td valign="top" style="padding:5px 18px 5px 0;color:#59616e;white-space:nowrap">${escaped(label)}</td><td valign="top" style="padding:5px 0">${lines(value)}</td></tr>`).join('')}
          </table>
        </td></tr>
      </table>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"><title>${escaped(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;color:#12161c;font:16px/1.45 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6"><tr><td align="center" style="padding:20px 10px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:10px;text-align:left">
    <tr><td style="padding:24px;background:#15399a;color:#ffffff;border-radius:10px 10px 0 0">
      <p style="margin:0 0 14px;font-weight:600">Door to Door</p>
      <h1 style="margin:0;font-size:24px;line-height:1.25">${escaped(title)}</h1>
      <p style="margin:8px 0 0;color:#cfdcff">${escaped(about)}</p>
      <p style="margin:14px 0 0;font-size:18px;font-weight:600">${escaped(total)}</p>
    </td></tr>
    <tr><td style="padding:20px 24px 12px">
      ${warnings.map((w) => `<p style="margin:0 0 12px;padding:10px 14px;background:#fdf2d8;border:1px solid #ecd9a4;border-radius:6px">${escaped(w)}</p>`).join('')}
      ${journeys.map(({ journey, parts }) => `<h2 style="margin:8px 0 12px;font-size:19px">${escaped(heading(journey))}</h2>${parts.map(card).join('')}`).join('')}
      ${leftovers.length ? `<h2 style="margin:8px 0;font-size:19px">Still booked, but not part of this trip</h2>${leftovers.map((l) => `<p style="margin:0 0 8px">${escaped(l)}</p>`).join('')}` : ''}
      ${notes.map((n) => `<p style="margin:0 0 8px;font-size:14px;color:#59616e">${escaped(n)}</p>`).join('')}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;

  const references = Object.fromEntries(booking.segments.flatMap((r) => (isBooked(r) && r.confirmationId ? [[r.segmentId, r.confirmationId]] : [])));
  return {
    subject: `Your trip to ${placeName(first.to)}, ${formatDate(first.departAt, first.from, locale)}`,
    text, html,
    attachments: [{ filename: 'trip.ics', content: toCalendar(itinerary, references), contentType: 'text/calendar; charset=utf-8' }],
  };
}

/** The one with a code to type in. */
export function codeEmail(purpose: 'confirm' | 'reset', code: string, minutes: number): Omit<Message, 'to'> {
  const shown = `${code.slice(0, 4)} ${code.slice(4)}`;
  return {
    subject: purpose === 'confirm' ? `${shown} is your Door to Door code` : `${shown} is your code to choose a new password`,
    text: [
      purpose === 'confirm' ? 'Type this code in Door to Door to confirm your email address:' : 'Type this code in Door to Door to choose a new password:',
      '', shown, '', `It works for ${minutes} minutes. If you did not ask for it, you can ignore this email. Do not give the code to anyone.`,
    ].join('\n'),
  };
}
