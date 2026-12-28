/** Official sites that sell train and local transit tickets. Add a line here to cover another operator or city. */
import type { Point } from '../util/geo.ts';

/** By the operator names used in stations.ts. */
export const RAIL_SITES: Record<string, string> = {
  'National Rail': 'https://www.nationalrail.co.uk/',
  Eurostar: 'https://www.eurostar.com/',
  SNCF: 'https://www.sncf-connect.com/',
  SNCB: 'https://www.belgiantrain.be/',
  NS: 'https://www.ns.nl/',
  CFL: 'https://www.cfl.lu/',
  'Deutsche Bahn': 'https://int.bahn.de/en',
  DSB: 'https://www.dsb.dk/',
  SJ: 'https://www.sj.se/',
  Vy: 'https://www.vy.no/',
  SBB: 'https://www.sbb.ch/',
  Trenitalia: 'https://www.trenitalia.com/',
  OBB: 'https://www.oebb.at/',
  'Ceske drahy': 'https://www.cd.cz/',
  ZSSK: 'https://www.zssk.sk/',
  MAV: 'https://www.mav-start.hu/',
  'PKP Intercity': 'https://www.intercity.pl/',
  SZ: 'https://potniski.sz.si/',
  HZPP: 'https://www.hzpp.hr/',
  Renfe: 'https://www.renfe.com/',
  'Comboios de Portugal': 'https://www.cp.pt/',
  'Irish Rail': 'https://www.irishrail.ie/',
  VR: 'https://www.vr.fi/',
  TCDD: 'https://ebilet.tcddtasimacilik.gov.tr/',
  ONCF: 'https://www.oncf-voyages.ma/',
  'Egyptian National Railways': 'https://enr.gov.eg/',
  'JR Shinkansen': 'https://smart-ex.jp/en/',
  'Korail KTX': 'https://www.korail.com/',
  'Taiwan High Speed Rail': 'https://en.thsrc.com.tw/',
  'China Railway': 'https://www.12306.cn/en/index.html',
  'Indian Railways': 'https://www.irctc.co.in/',
  Amtrak: 'https://www.amtrak.com/',
  Brightline: 'https://www.gobrightline.com/',
  'VIA Rail': 'https://www.viarail.ca/',
  'NSW TrainLink': 'https://transportnsw.info/regional',
  'Kereta Api Indonesia': 'https://booking.kai.id/',
  'Vietnam Railways': 'https://dsvn.vn/',
  'Haramain High Speed Railway': 'https://sar.hhr.sa/',
};

/** Names Deutsche Bahn's search knows its stations by, where they differ from stations.ts. */
export const BAHN_NAMES: Record<string, string> = {
  'Cologne Hbf': 'Köln Hbf', 'Frankfurt Hbf': 'Frankfurt(Main)Hbf', 'Munich Hbf': 'München Hbf',
  'Nuremberg Hbf': 'Nürnberg Hbf', 'Hanover Hbf': 'Hannover Hbf', 'Dresden Hbf': 'Dresden Hbf',
};

/** Where to pay for local transit, within `radiusKm` of each city. */
export const TRANSIT_SITES: (Point & { radiusKm: number; name: string; url: string; opens: string })[] = [
  { name: 'OMNY', url: 'https://omny.info/', opens: 'How to pay by tapping a card or phone. You buy nothing in advance.', lat: 40.73, lon: -73.95, radiusKm: 30 },
  { name: 'Transport for London', url: 'https://tfl.gov.uk/fares/', opens: 'Fares, and how to pay by tapping a card or phone.', lat: 51.507, lon: -0.128, radiusKm: 30 },
  { name: 'Île-de-France Mobilités', url: 'https://www.iledefrance-mobilites.fr/en/tickets-fares', opens: 'Tickets for Paris and its airports. Nothing is filled in.', lat: 48.857, lon: 2.352, radiusKm: 40 },
  { name: 'Namma Metro', url: 'https://english.bmrc.co.in/tickets', opens: 'Metro tickets. Nothing is filled in.', lat: 12.972, lon: 77.594, radiusKm: 30 },
  { name: 'DART', url: 'https://www.dart.org/fare/general-fares-and-overview/gopass', opens: 'The GoPass app sells tickets. Nothing is filled in.', lat: 32.85, lon: -96.85, radiusKm: 45 },
  { name: 'Chennai Metro', url: 'https://tickets.chennaimetrorail.org/onlineticket', opens: 'Metro tickets. Nothing is filled in.', lat: 13.05, lon: 80.22, radiusKm: 25 },
];

/**
 * Countries where Uber runs rides, as of 2026: https://www.mappr.co/?p=3840
 * It may cover only some cities in each.
 */
export const UBER_COUNTRIES = new Set((
  'AD AR AU AT BH BD BB BE BO BR CA CL CO CR HR CZ DK DO EC EG SV EE FI FR DE GH GR GT HN HK HU IN IE IT JM JP JO KE KW LB LT LU MT MX '
  + 'NP NL NZ NG NO PA PY PE PL PT QA RO LC SA SK SI ZA KR ES LK SE CH TW TR UG UA AE GB US UY'
).split(' '));
