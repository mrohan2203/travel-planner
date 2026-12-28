/**
 * Where to book each segment for real. The app cannot buy tickets on these
 * sites, so it opens them with as much filled in as their links allow.
 *
 * Published link formats:
 *   Uber's app        https://developer.uber.com/docs/deep-linking
 *   Google Maps route https://developers.google.com/maps/documentation/urls/get-started
 * Uber's website, the Google Maps cab search, airlines and Deutsche Bahn publish none for this.
 * Theirs copy the addresses those sites use themselves, so they may change without notice.
 */
import { CABINS } from '../../../shared/trip.ts';
import { ONE_ADULT, partyText, peopleIn } from '../../../shared/party.ts';
import type { BookingLink, FlightLeg, Offer, Place, Travellers } from '../../../shared/types.ts';
import { kiwiSearch, siteOf } from '../data/airlineSites.ts';
import { BAHN_NAMES, RAIL_SITES, TRANSIT_SITES, UBER_COUNTRIES } from '../data/bookingSites.ts';
import { PARTNER_GROUPS } from '../data/alliances.ts';
import { cabsFor } from '../planner/party.ts';
import { distanceKm } from '../util/geo.ts';
import { localClock } from '../util/time.ts';

export interface LinkOptions {
  /** Uber asks apps to send the ID it gives them. Links also open without one. */
  uberClientId?: string;
  /** Missing means one adult. */
  party?: Travellers;
}

/** Spaces become %20, because some of these sites show a plus sign as it is. */
const query = (params: Record<string, string | undefined>) =>
  Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`).join('&');

/** Google Maps finds airports by name. Their coordinates can land on a car park. */
const named = (p: Place) => (p.kind === 'airport' ? `${p.label} (${p.code})` : coordinates(p));
const coordinates = (p: Place) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

/** Best first. Walks have none. */
export function bookingLinks(offer: Offer, options: LinkOptions = {}): BookingLink[] {
  switch (offer.mode) {
    case 'flight': return flightLinks(offer, options.party);
    case 'train': return trainLinks(offer);
    case 'transit': return transitLinks(offer);
    case 'cab': return cabLinks(offer, options);
    default: return [];
  }
}

const allOf = (names: string[]) => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** How to spot the chosen flights in an airline's own list. */
function toPick(legs: FlightLeg[]): string {
  const numbers = legs.map((leg) => leg.number).filter((n) => n !== undefined);
  if (numbers.length < legs.length) return 'the one that leaves at the time shown here';
  return numbers.length > 1 ? allOf(numbers) : numbers[0]!;
}

/**
 * The airline's own site first, with the route and date filled in where its links
 * allow. No airline link opens one chosen flight, so the traveller picks it there.
 * Kiwi.com's link does open it, so that comes first when the airline's page would
 * be empty, or when the trip mixes airlines and no single one is sure to sell it.
 */
function flightLinks({ from, to, departAt, link, flights = [], quote, sellers, soldBy, cabin }: Offer, party = ONE_ADULT): BookingLink[] {
  const trip = { from: from.code!, fromName: from.label, to: to.code!, date: localClock(departAt, from.timeZone).slice(0, 10), party };
  const several = peopleIn(party) > 1;
  const names = [...new Set(flights.map((leg) => leg.airline))];
  const mixed = names.length > 1;
  const exact = link && new URL(link.url).hostname.endsWith('kiwi.com') ? link.url : undefined;
  // Partners sell each other's flights. The one flying the longest part is the likeliest to list the whole trip.
  // An airline known to charge a price for the trip does sell it.
  const known = flights.find((leg) => leg.airline === sellers?.[1]?.site);
  const main = known ?? (flights.length ? flights.reduce((longest, leg) => (leg.durationMin > longest.durationMin ? leg : longest)) : undefined);
  const site = main && siteOf(main);
  const partners = !mixed || known !== undefined || PARTNER_GROUPS.some((group) => names.every((name) => group.has(name)));

  const unsure = quote.kind === 'estimate' ? ' This flight comes from past timetables, so it may not run that day.' : '';
  // The airline links are only known to work for economy.
  const seat = cabin && cabin !== 'economy' ? ` Choose ${CABINS[cabin].toLowerCase()} there.` : '';
  const links: BookingLink[] = [];
  if (site && partners) {
    const pick = toPick(flights);
    const opens = !site.trip
      ? `This site cannot be opened with your trip filled in. Search ${trip.from} to ${trip.to}, one way, then pick ${pick}.`
      : site.first ? `Route and date filled in. ${site.first} and pick ${pick}.` : `Lists flights for your route and date. Pick ${pick}.`;
    links.push({ site: main!.airline, airline: true, url: site.trip?.(trip) ?? site.home, opens: `${opens}${several ? ` ${site.trip && (site.children || peopleIn(party) === party.adults) ? 'Check that it has' : 'Set'} ${partyText(party)}.` : ''}${mixed && !known ? ` It sells ${allOf(names)} together on some trips, not all.` : ''}${seat}${unsure}` });
  }
  if (exact) {
    const kiwi: BookingLink = { site: 'Kiwi.com', url: exact, opens: `Opens this exact trip and date${several ? `, for ${partyText(party)}` : ''}.${mixed ? ` ${allOf(names)} may not sell it as one ticket, and Kiwi.com sells it in one go.` : ''}` };
    if (mixed || !site?.trip) links.unshift(kiwi);
    else links.push(kiwi);
  }
  if (!links.length) links.push({ site: 'Kiwi.com', url: kiwiSearch(trip), opens: `Lists flights for your route and date. ${several ? `Set ${partyText(party)}. ` : ''}${flights.length ? `Pick ${toPick(flights)}.` : ''}${seat}${unsure}` });
  // The site the traveller chose comes first.
  return links.sort((a, b) => Number(b.site === soldBy) - Number(a.site === soldBy));
}

function cabLinks({ from, to }: Offer, { uberClientId, party = ONE_ADULT }: LinkOptions): BookingLink[] {
  const cars = cabsFor(party) > 1 ? ` You need ${cabsFor(party)} cars, or one large one.` : '';
  const nearby: BookingLink = {
    site: 'Google Maps', url: `https://www.google.com/maps/search/taxi/@${coordinates(from)},14z`,
    opens: `Lists cab companies near the pickup. Give them the details shown here.${cars}`,
  };
  if (!UBER_COUNTRIES.has(from.countryCode)) return [nearby];
  const stop = (p: Place) => JSON.stringify({ addressLine1: p.label, latitude: p.lat, longitude: p.lon });
  const url = `https://m.uber.com/looking?${query({ pickup: stop(from), 'drop[0]': stop(to) })}`;
  const appUrl = `https://m.uber.com/ul/?${query({
    client_id: uberClientId, action: 'setPickup',
    'pickup[latitude]': from.lat.toFixed(6), 'pickup[longitude]': from.lon.toFixed(6), 'pickup[nickname]': from.label, 'pickup[formatted_address]': from.label,
    'dropoff[latitude]': to.lat.toFixed(6), 'dropoff[longitude]': to.lon.toFixed(6), 'dropoff[nickname]': to.label, 'dropoff[formatted_address]': to.label,
  })}`;
  const airport = from.kind === 'airport' || to.kind === 'airport';
  return [{ site: 'Uber', url, appUrl, opens: `Pickup and drop-off filled in. Set the date and time there.${airport ? ' Uber can miss the terminal, so check the airport end.' : ''}${cars}` }, nearby];
}

function transitLinks({ from, to, link }: Offer): BookingLink[] {
  const route: BookingLink = {
    site: 'Google Maps', url: `https://www.google.com/maps/dir/?${query({ api: '1', origin: named(from), destination: named(to), travelmode: 'transit' })}`,
    opens: 'Shows lines and stops for this route. Set the time there.', sellsTickets: false,
  };
  // A night bus is not run by the metro, so its ticket page would be wrong.
  if (link) return [route, { site: link.label, url: link.url, opens: 'The operator\'s own list of departures.', sellsTickets: false }];
  const seller = TRANSIT_SITES.find((s) => distanceKm(from, s) <= s.radiusKm && distanceKm(to, s) <= s.radiusKm);
  return seller ? [{ site: seller.name, url: seller.url, opens: seller.opens }, route] : [route];
}

function trainLinks({ from, to, departAt, serviceName }: Offer): BookingLink[] {
  // Two operators on one trip each sell their own part.
  const operators = Object.keys(RAIL_SITES).filter((name) => serviceName.split(' and ').includes(name));
  return operators.map((name) => {
    if (name === 'Deutsche Bahn' && from.countryCode === 'DE' && to.countryCode === 'DE') {
      const [a, b] = [from, to].map((p) => BAHN_NAMES[p.label] ?? p.label);
      const when = `${localClock(departAt, from.timeZone)}:00`;
      const search = query({ sts: 'true', so: a, zo: b, kl: '2', r: '13:16:KLASSENLOS:1', soid: `O=${a}`, zoid: `O=${b}`, hd: when, hza: 'D' });
      return { site: name, url: `https://int.bahn.de/en/buchung/fahrplan/suche#${search}`, opens: 'Stations, date and time filled in.' };
    }
    return { site: name, url: RAIL_SITES[name]!, opens: 'Nothing is filled in. Enter the details shown here.' };
  });
}
