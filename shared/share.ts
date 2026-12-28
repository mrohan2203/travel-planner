/** Turns a trip into a calendar file, and into a message for whoever is waiting at the other end. */
import type { Itinerary, Journey, Place, Segment } from './types.ts';
import { formatDate, formatTime, MODE_LABEL, placeName } from './format.ts';

const stamp = (iso: string) => `${iso.slice(0, 19).replace(/[-:]/g, '')}Z`;
const escaped = (text: string) => text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Calendar files allow 75 bytes a line. Longer ones carry on after a space. */
function fold(line: string): string {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const lines = [''];
  for (const letter of line) {
    if (bytes(lines.at(-1)! + letter) > (lines.length > 1 ? 74 : 75)) lines.push('');
    lines[lines.length - 1] += letter;
  }
  return lines.join('\r\n ');
}

const when = (iso: string, place: Place) => `${formatTime(iso, place)}, ${formatDate(iso, place)}`;
const alarm = (minutes: number, text: string) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escaped(text)}`, `TRIGGER:-PT${minutes}M`, 'END:VALARM'];

/** One event for each part of the trip. `references` holds booking references by segment. */
export function toCalendar(itinerary: Itinerary, references: Record<string, string> = {}): string {
  const events = itinerary.journeys.flatMap((journey) => journey.segments.map((s, i) => {
    const title = s.mode === 'flight' ? `Flight ${s.serviceName}, ${s.from.code} to ${s.to.code}` : `${MODE_LABEL[s.mode]} to ${placeName(s.to)}`;
    const notes = [
      `Leaves ${placeName(s.from)} at ${when(s.departAt, s.from)}`, `Arrives ${placeName(s.to)} at ${when(s.arriveAt, s.to)}`,
      ...(s.flights && s.flights.length > 1 ? s.flights.map((f) => `${f.airline}${f.number ? ` ${f.number}` : ''}: ${f.from.code} to ${f.to.code}`) : []),
      ...(references[s.id] ? [`Reference ${references[s.id]}`] : []),
      'Times are local to each place.',
    ];
    return [
      'BEGIN:VEVENT', `UID:${s.id}@door-to-door`, `DTSTAMP:${stamp(itinerary.createdAt)}`, `DTSTART:${stamp(s.departAt)}`, `DTEND:${stamp(s.arriveAt)}`,
      `SUMMARY:${escaped(title)}`, `LOCATION:${escaped(placeName(s.from))}`, `DESCRIPTION:${escaped(notes.join('\n'))}`,
      ...(i === 0 ? alarm(60, 'Leave in an hour') : []), ...(s.mode === 'flight' ? alarm(24 * 60, 'Your flight is tomorrow. Check in.') : []),
      'END:VEVENT',
    ];
  }));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Door to Door//Trip//EN', 'CALSCALE:GREGORIAN', ...events.flat(), 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}

const lastRide = (journey: Journey): Segment | undefined => journey.segments.findLast((s) => s.mode === 'flight' || s.mode === 'train');

/** What a person picking the traveller up needs, and nothing about prices or references. */
export function pickUpMessage(journey: Journey): string {
  const ride = lastRide(journey);
  if (!ride) return `I arrive at ${placeName(journey.to)} at about ${when(journey.arriveAt, journey.to)}.`;
  const after = journey.segments[journey.segments.indexOf(ride) + 1];
  const last = ride.flights?.at(-1);
  const name = last ? `${last.airline}${last.number ? ` ${last.number}` : ''} from ${last.from.name}` : ride.serviceName;
  return [
    `I arrive at ${placeName(ride.to)} at ${when(ride.arriveAt, ride.to)}, on ${name}.`,
    ...(after ? [`I should be out by about ${formatTime(after.departAt, after.from)}.`] : []),
    'Times are local. Please check that it is on time before you set off.',
  ].join('\n');
}
