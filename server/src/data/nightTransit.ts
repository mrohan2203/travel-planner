/**
 * Buses that run while a city's ordinary transit is closed. Each row is one
 * route with the times it leaves its first stop, in both directions.
 */
import type { Point } from '../util/geo.ts';

export interface NightStop extends Point {
  name: string;
  /** Minutes from the first stop. */
  min: number;
}

export interface NightRoute {
  route: string;
  timeZone: string;
  operator: string;
  timetable: string;
  /** In the order the bus reaches them on the way out. */
  stops: NightStop[];
  /** Local departure times from the first stop, and from the last stop on the way back. */
  out: string[];
  back: string[];
  currency: string;
  /** Fare for a trip along this share of the route, from 0 to 1. */
  fare: (share: number) => number;
}

export const NIGHT_ROUTES: NightRoute[] = [
  {
    // Departures: MTC's own list, without a date, read in December 2026. It gives only the ends of
    // the route. Stops: https://www.tnbusstand.com/chennai/mtc/routes/18A. Minutes between stops are
    // worked out at 35 to 40 km/h. Fares follow the reported night fares of 10 to 32 rupees.
    route: '18A', timeZone: 'Asia/Kolkata', operator: 'MTC',
    timetable: 'https://mtcbus.tn.gov.in/uploads/pdfs/NIGHTSERVICE.pdf',
    stops: [
      { name: 'Kilambakkam', lat: 12.8723, lon: 80.0815, min: 0 },
      { name: 'Tambaram', lat: 12.9293, lon: 80.1207, min: 14 },
      { name: 'Pallavaram', lat: 12.9676, lon: 80.1521, min: 24 },
      { name: 'Thirusoolam Airport', lat: 12.9805, lon: 80.1658, min: 29 },
      { name: 'Guindy', lat: 13.008, lon: 80.2131, min: 41 },
      { name: 'Saidapet', lat: 13.0233, lon: 80.2237, min: 45 },
      { name: 'M.G.R. Central', lat: 13.0825, lon: 80.2755, min: 59 },
      { name: 'Broadway', lat: 13.0869, lon: 80.2838, min: 63 },
    ],
    out: ['00:00', '00:05', '00:15', '00:30', '01:00', '01:25', '01:55', '03:30'],
    back: ['00:15', '01:45', '02:20', '02:30', '02:50', '03:20', '03:40', '22:10', '22:20', '22:50', '23:20', '23:45'],
    currency: 'INR', fare: (share) => Math.round(10 + 22 * share),
  },
];
