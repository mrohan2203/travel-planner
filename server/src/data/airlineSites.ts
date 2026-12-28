/**
 * Each airline's own booking site, by the code its flight numbers start with.
 *
 * No airline publishes a link format that opens one chosen flight to everyone.
 * Those with a `trip` below open their own search with the route and date in it.
 * Unless noted, each was opened in a browser on 26 December 2026 and showed the
 * right trip, for one adult. Other parties have not been tried in a browser, so the
 * app asks the traveller to check the number. They copy the addresses the sites use themselves, so they may change.
 */
import type { FlightLeg, Travellers } from '../../../shared/types.ts';
import { codeOfAirline } from './world.ts';

export interface TripSearch {
  /** Airport codes. */
  from: string;
  /** The departure airport's name. */
  fromName: string;
  to: string;
  /** YYYY-MM-DD, local to the departure airport. */
  date: string;
  party: Travellers;
}

interface AirlineSite {
  home: string;
  /** Lists the flights for this route and date. Missing when no link that does so was found. */
  trip?: (trip: TripSearch) => string;
  /** The link carries children and infants, not only adults. */
  children?: true;
  /** What to do before the flights are listed, on sites that only fill in the form. */
  first?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parts = (date: string) => {
  const [year, month, day] = date.split('-') as [string, string, string];
  return { year, month, day, name: MONTHS[Number(month) - 1]! };
};
const compact = (date: string) => date.replaceAll('-', '');

const ryanair: AirlineSite = {
  home: 'https://www.ryanair.com/', children: true,
  trip: ({ from, to, date, party: { adults, children, infants } }) => `https://www.ryanair.com/gb/en/trip/flights/select?adults=${adults}&teens=0&children=${children}&infants=${infants}&dateOut=${date}&dateIn=&isConnectedFlight=false&discount=0&promoCode=&isReturn=false&originIata=${from}&destinationIata=${to}`,
};
const wizz: AirlineSite = {
  home: 'https://www.wizzair.com/', children: true,
  trip: ({ from, to, date, party: { adults, children, infants } }) => `https://www.wizzair.com/en-gb/booking/select-flight/${from}/${to}/${date}/null/${adults}/${children}/${infants}/null`,
};
/**
 * One form serves the whole group. With only a code, it looks the airport's name up, and when
 * that is slow it puts its own default, such as New York, in the From field. A link that also
 * gives the name leaves it nothing to replace (checked on 28 December 2026).
 */
const lufthansaGroup = (home: string): AirlineSite => ({
  home, children: true,
  trip: ({ from, fromName, to, date, party: { adults, children, infants } }) => `${home}us/en/homepage?OriginCode=${from}&DestinationCode=${to}&DepartureDate=${date}T00:00:00&PaxAdults=${adults}&PaxChildren=${children}&PaxInfants=${infants}&Cabin=E&TripType=oneway&${encodeURIComponent('flightQuery.flightSegments[0].originCode.airport')}=${encodeURIComponent(`${fromName} (${from})`)}`,
  first: 'Check the From airport, then search',
});
/** The form fills in but stays on a round trip. */
const airFranceKlm = (home: string, search: string): AirlineSite => ({
  home,
  trip: ({ from, to, date, party: { adults } }) => `${search}?pax=${adults}:0:0:0:0:0:0:0&cabinClass=ECONOMY&activeConnection=0&connections=${from}:A:${compact(date)}%3E${to}:A&bookingFlow=LEISURE`,
  first: 'Change round trip to one way, then search',
});

export const AIRLINE_SITES: Record<string, AirlineSite> = {
  // The test browser was asked to prove it was not a robot after the site had accepted the trip.
  AA: {
    home: 'https://www.aa.com/',
    trip: ({ from, to, date, party: { adults } }) => `https://www.aa.com/booking/search?locale=en_US&pax=${adults}&adult=${adults}&child=0&type=OneWay&searchType=Revenue&cabin=&carriers=ALL&slices=${encodeURIComponent(JSON.stringify([{ orig: from, origNearby: false, dest: to, destNearby: false, date }]))}`,
  },
  AS: { home: 'https://www.alaskaair.com/', children: true, trip: ({ from, to, date, party: { adults, children, infants } }) => `https://www.alaskaair.com/search/results?A=${adults}&C=${children}&L=${infants}&O=${from}&D=${to}&OD=${date}&RT=false&FT=false&FREF=1` },
  B6: { home: 'https://www.jetblue.com/', children: true, trip: ({ from, to, date, party: { adults, children, infants } }) => `https://www.jetblue.com/booking/flights?from=${from}&to=${to}&depart=${date}&isMultiCity=false&noOfRoute=1&lang=en&adults=${adults}&children=${children}&infants=${infants}&sharedMarket=false&roundTripFaresFlag=false&usePoints=false` },
  DL: {
    home: 'https://www.delta.com/',
    trip: ({ from, to, date, party: { adults } }) => {
      const { year, month, day } = parts(date);
      return `https://www.delta.com/flight-search/book-a-flight?tripType=ONE_WAY&originCity=${from}&destinationCity=${to}&departureDate=${month}/${day}/${year}&paxCount=${adults}`;
    },
    first: 'Press Find Flights',
  },
  EK: {
    home: 'https://www.emirates.com/', children: true,
    trip: ({ from, to, date, party: { adults, children, infants } }) => {
      const { year, day, name } = parts(date);
      return `https://www.emirates.com/sessionhandler.aspx?pageurl=/IBE.aspx&pub=/us/english&j=f&section=IBE&TID=OW&seldcity1=${from}&selacity1=${to}&selddate1=${day}-${name}-${year.slice(2)}&seladults=${adults}&selchildren=${children}&selinfants=${infants}&selcabinclass=0`;
    },
  },
  EY: { home: 'https://www.etihad.com/', trip: ({ from, to, date, party: { adults } }) => `https://digital.etihad.com/book/search?LANGUAGE=EN&CHANNEL=DESKTOP&B_LOCATION=${from}&E_LOCATION=${to}&TRIP_TYPE=O&CABIN=E&TRAVELERS=${Array(adults).fill('ADT').join(',')}&TRIP_FLOW_TYPE=AVAILABILITY&DATE_1=${compact(date)}0000&FLOW=REVENUE` },
  F9: {
    home: 'https://www.flyfrontier.com/',
    trip: ({ from, to, date, party: { adults } }) => {
      const { year, day, name } = parts(date);
      return `https://booking.flyfrontier.com/Flight/InternalSelect?o1=${from}&d1=${to}&dd1=${name}%20${day},%20${year}&ADT=${adults}&mon=true&promo=`;
    },
  },
  QR: { home: 'https://www.qatarairways.com/', children: true, trip: ({ from, to, date, party: { adults, children, infants } }) => `https://booking.qatarairways.com/nsp/views/showBooking.action?widget=QR&searchType=F&addTaxToFare=Y&minPurTime=0&selLang=en&tripType=O&fromStation=${from}&toStation=${to}&departing=${date}&bookingClass=E&adults=${adults}&children=${children}&infants=${infants}&ofw=0&teenager=0&flexibleDate=off&allowRedemption=N` },
  UA: { home: 'https://www.united.com/', trip: ({ from, to, date, party: { adults } }) => `https://www.united.com/en/us/fsr/choose-flights?f=${from}&t=${to}&d=${date}&sc=7&px=${adults}&taxng=1&tt=1&clm=7&st=bestmatches&tqp=R` },
  VS: { home: 'https://www.virginatlantic.com/', children: true, trip: ({ from, to, date, party: { adults, children, infants } }) => `https://www.virginatlantic.com/en-US/flights/search/slice?origin=${from}&destination=${to}&departing=${date}&passengers=a${adults}t0c${children}i${infants}` },
  FR: ryanair, RK: ryanair,
  W4: wizz, W6: wizz, W9: wizz,
  LH: lufthansaGroup('https://www.lufthansa.com/'),
  LX: lufthansaGroup('https://www.swiss.com/'),
  OS: lufthansaGroup('https://www.austrian.com/'),
  AF: airFranceKlm('https://www.airfrance.com/', 'https://wwws.airfrance.us/search/offers'),
  KL: airFranceKlm('https://www.klm.com/', 'https://www.klm.com/search/offers'),

  // Tried, but no working link was found: British Airways never finished loading, and Cathay Pacific, Southwest and easyJet rejected or dropped the trip.
  BA: { home: 'https://www.britishairways.com/' },
  CX: { home: 'https://www.cathaypacific.com/' },
  WN: { home: 'https://www.southwest.com/' },
  U2: { home: 'https://www.easyjet.com/' },

  // Not tried.
  '6E': { home: 'https://www.goindigo.in/' },
  A3: { home: 'https://en.aegeanair.com/' },
  AC: { home: 'https://www.aircanada.com/' },
  AI: { home: 'https://www.airindia.com/' },
  AK: { home: 'https://www.airasia.com/' },
  AM: { home: 'https://www.aeromexico.com/' },
  AT: { home: 'https://www.royalairmaroc.com/' },
  AV: { home: 'https://www.avianca.com/' },
  AY: { home: 'https://www.finnair.com/' },
  AZ: { home: 'https://www.ita-airways.com/' },
  BR: { home: 'https://www.evaair.com/' },
  CI: { home: 'https://www.china-airlines.com/' },
  CM: { home: 'https://www.copaair.com/' },
  D8: { home: 'https://www.norwegian.com/' },
  DE: { home: 'https://www.condor.com/' },
  DY: { home: 'https://www.norwegian.com/' },
  EI: { home: 'https://www.aerlingus.com/' },
  ET: { home: 'https://www.ethiopianairlines.com/' },
  EW: { home: 'https://www.eurowings.com/' },
  FI: { home: 'https://www.icelandair.com/' },
  FZ: { home: 'https://www.flydubai.com/' },
  GA: { home: 'https://www.garuda-indonesia.com/' },
  GF: { home: 'https://www.gulfair.com/' },
  HV: { home: 'https://www.transavia.com/' },
  IB: { home: 'https://www.iberia.com/' },
  IX: { home: 'https://www.airindiaexpress.com/' },
  JL: { home: 'https://www.jal.co.jp/' },
  JQ: { home: 'https://www.jetstar.com/' },
  KE: { home: 'https://www.koreanair.com/' },
  KQ: { home: 'https://www.kenya-airways.com/' },
  KU: { home: 'https://www.kuwaitairways.com/' },
  LA: { home: 'https://www.latamairlines.com/' },
  LO: { home: 'https://www.lot.com/' },
  MH: { home: 'https://www.malaysiaairlines.com/' },
  MS: { home: 'https://www.egyptair.com/' },
  NH: { home: 'https://www.ana.co.jp/' },
  NZ: { home: 'https://www.airnewzealand.com/' },
  PC: { home: 'https://www.flypgs.com/' },
  PR: { home: 'https://www.philippineairlines.com/' },
  QF: { home: 'https://www.qantas.com/' },
  QP: { home: 'https://www.akasaair.com/' },
  RJ: { home: 'https://www.rj.com/' },
  SA: { home: 'https://www.flysaa.com/' },
  SG: { home: 'https://www.spicejet.com/' },
  SK: { home: 'https://www.flysas.com/' },
  SN: { home: 'https://www.brusselsairlines.com/' },
  SQ: { home: 'https://www.singaporeair.com/' },
  SV: { home: 'https://www.saudia.com/' },
  TG: { home: 'https://www.thaiairways.com/' },
  TK: { home: 'https://www.turkishairlines.com/' },
  TO: { home: 'https://www.transavia.com/' },
  TP: { home: 'https://www.flytap.com/' },
  TR: { home: 'https://www.flyscoot.com/' },
  UL: { home: 'https://www.srilankan.com/' },
  VA: { home: 'https://www.virginaustralia.com/' },
  VN: { home: 'https://www.vietnamairlines.com/' },
  VY: { home: 'https://www.vueling.com/' },
  WS: { home: 'https://www.westjet.com/' },
  WY: { home: 'https://www.omanair.com/' },
};

/** Kiwi.com's own search, for airlines that are not listed above. */
export const kiwiSearch = ({ from, to, date }: Pick<TripSearch, 'from' | 'to' | 'date'>) => `https://www.kiwi.com/deep?from=${from}&to=${to}&departure=${date}&lang=en`;

/** Found by the flight number, or by the name for flights recorded without one. */
export const siteOf = ({ number, airline }: FlightLeg): AirlineSite | undefined => AIRLINE_SITES[number?.split(' ')[0] ?? codeOfAirline(airline) ?? ''];
