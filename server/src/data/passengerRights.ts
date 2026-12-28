/**
 * What an airline owes when a flight is late or cancelled, for the four sets of
 * rules that this app knows. It says what the rules offer, never that a claim
 * will succeed. Checked on 27 December 2026 against the page linked from each.
 *
 * Regulation (EU) 2026/2202 changes parts of the EU rules during 2027. The
 * amounts, distances and three hours used here stay the same.
 */
import type { FlightLeg, Offer, PassengerRight } from '../../../shared/types.ts';
import { distanceKm } from '../util/geo.ts';
import { money } from '../util/money.ts';
import { separateAt } from './alliances.ts';
import { airlineByCode, airportByCode } from './world.ts';

/** The EU, its outermost regions, and Iceland, Norway and Switzerland, where the EU rules apply too. */
const EU = new Set('AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK GP GF MF MQ RE YT IS NO CH'.split(' '));

const airlines = (codes: string): ReadonlySet<string> => new Set(codes.split(' ').flatMap((code) => airlineByCode(code) ?? []));
/** Airlines licensed in those countries. It matters only on the way in from elsewhere. Unsure ones are left out, so the app says too little instead of too much. */
const EU_AIRLINES = airlines(
  '5O D8 SK KL DX V7 FR SN SS AF LH WF EI W6 AZ TP NT PM IB UX VY DE X3 4Y TO HV OR EW LG WK TB AY DI QS DY DK GW A3 FI NO W4 LX LO VL OS BT KM XZ XK CE RO GQ 2L OU CD FB BQ EN OA E2 A2 CY TX H4 S4 SP E9 XR SR 6B T7 8R 2W BF B0 AP E4 DN',
);
const UK_AIRLINES = airlines('BA VS LS LM U2 W9 RK');

const LINKS = {
  EU: { url: 'https://europa.eu/youreurope/citizens/travel/passenger-rights/air/index_en.htm', label: 'Your Europe: air passenger rights' },
  UK: { url: 'https://www.caa.co.uk/air-passengers/travel-problems-and-rights/flight-delays-and-cancellations/delays/', label: 'UK Civil Aviation Authority: delays' },
  Canada: { url: 'https://otc-cta.gc.ca/eng/publication/flight-delays-and-cancellations-a-guide', label: 'Canadian Transportation Agency: guide' },
  US: { url: 'https://www.transportation.gov/individuals/aviation-consumer-protection/refunds', label: 'US Department of Transportation: refunds' },
};
type Law = keyof typeof LINKS;

/** Flights on one ticket. The rules treat them as one trip, from its first airport to its last. */
interface Ticket {
  legs: FlightLeg[];
  from: string;
  to: string;
  km: number;
}

function ticketsOf(offer: Offer): Ticket[] {
  const legs = offer.flights ?? [];
  const groups: FlightLeg[][] = [[]];
  legs.forEach((leg, i) => {
    groups.at(-1)!.push(leg);
    if (i < legs.length - 1 && separateAt(offer, i)) groups.push([]);
  });
  return groups.flatMap((group) => {
    const [a, b] = [airportByCode(group[0]?.from.code ?? ''), airportByCode(group.at(-1)?.to.code ?? '')];
    return a && b ? [{ legs: group, from: a.countryCode, to: b.countryCode, km: distanceKm(a, b) }] : [];
  });
}

const flownBy = (ticket: Ticket, list: ReadonlySet<string>) => ticket.legs.every((leg) => list.has(leg.flownBy ?? leg.airline));
const touches = (ticket: Ticket, country: string) => ticket.legs.some((leg) => [leg.from.code, leg.to.code].some((code) => airportByCode(code)?.countryCode === country));

const applies: Record<Law, (ticket: Ticket) => boolean> = {
  EU: (t) => EU.has(t.from) || (EU.has(t.to) && flownBy(t, EU_AIRLINES)),
  UK: (t) => t.from === 'GB' || (t.to === 'GB' && (flownBy(t, UK_AIRLINES) || flownBy(t, EU_AIRLINES))) || (EU.has(t.to) && flownBy(t, UK_AIRLINES)),
  Canada: (t) => touches(t, 'CA'),
  US: (t) => touches(t, 'US'),
};

const HOUR = 60;
const pay = (currency: string, ...steps: [hours: number, amount: number][]) => steps.map(([hours, amount]) => ({ lateMin: hours * HOUR, amount: money(amount, currency) }));

function pays(law: Law, { from, to, km }: Ticket): PassengerRight['pays'] {
  if (law === 'EU') return km <= 1500 ? pay('EUR', [3, 250]) : km <= 3500 || (EU.has(from) && EU.has(to)) ? pay('EUR', [3, 400]) : pay('EUR', [3, 300], [4, 600]);
  if (law === 'UK') return km <= 1500 ? pay('GBP', [3, 220]) : km <= 3500 ? pay('GBP', [3, 350]) : pay('GBP', [3, 260], [4, 520]);
  if (law === 'Canada') return pay('CAD', [3, 400], [6, 700], [9, 1000]);
  return [];
}

const TEXT: Record<Law, string> = {
  EU: 'For each traveller, when you arrive late or the flight is cancelled less than 14 days ahead. Not for causes outside the airline’s control, such as bad weather.',
  UK: 'For each traveller, when you arrive late or the flight is cancelled less than 14 days ahead. Not for causes outside the airline’s control, such as bad weather.',
  Canada: 'For each traveller, from a large airline. Small ones pay less. Only when the cause was in the airline’s control and not about safety, and you heard 14 days ahead or less.',
  US: 'Your money back if the flight is cancelled or very late and you choose not to travel. No law sets a payment for the delay itself.',
};
/** The hours after which a US flight counts as very late, for a ticket within the country and for any other. */
const US_LATE = { within: 3 * HOUR, abroad: 6 * HOUR };

/** Every set of rules that covers at least one ticket of a flight, the most generous first. */
export function rightsOf(offer: Offer): PassengerRight[] {
  const tickets = ticketsOf(offer);
  return (Object.keys(LINKS) as Law[]).flatMap((law): PassengerRight[] => {
    const covered = tickets.filter(applies[law]);
    if (!covered.length) return [];
    // Two tickets are two claims, so the figures are for the one that pays more.
    const best = covered.map((t) => pays(law, t)).reduce((a, b) => ((b.at(-1)?.amount.amountMinor ?? 0) > (a.at(-1)?.amount.amountMinor ?? 0) ? b : a));
    return [{
      law, pays: best, text: TEXT[law], link: LINKS[law],
      ...(covered.length < tickets.length ? { onlyFor: covered.flatMap((t) => t.legs.map((l) => l.number ?? `${l.from.code} to ${l.to.code}`)) } : {}),
      ...(law === 'US' ? { refundAfterMin: covered.every((t) => t.from === 'US' && t.to === 'US') ? US_LATE.within : US_LATE.abroad } : {}),
    }];
  });
}
