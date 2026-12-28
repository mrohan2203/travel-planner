/**
 * Main railway stations for the train provider, grouped by network. Two
 * stations are linked only when they share a network. This is a sample, not a
 * timetable: operators are real, coordinates are approximate and lines are assumed to be direct.
 */
type Row = [code: string, name: string, countryCode: string, lat: number, lon: number];

export interface RailNetwork {
  id: string;
  operator: string;
  /** Average speed over a journey, stops included. */
  speedKmh: number;
  /** Typical standard-class fare per km in US dollars. */
  usdPerKm: number;
  stations: Row[];
}

export const RAIL_NETWORKS: RailNetwork[] = [
  {
    id: 'europe', operator: 'the national railways', speedKmh: 150, usdPerKm: 0.17,
    stations: [
      ['LON', 'London St Pancras', 'GB', 51.5314, -0.1261], ['BHM', 'Birmingham New Street', 'GB', 52.4778, -1.9],
      ['MAN', 'Manchester Piccadilly', 'GB', 53.4774, -2.2309], ['LDS', 'Leeds', 'GB', 53.7947, -1.5476],
      ['YRK', 'York', 'GB', 53.958, -1.093], ['NCL', 'Newcastle', 'GB', 54.9683, -1.6174],
      ['EDB', 'Edinburgh Waverley', 'GB', 55.952, -3.1883], ['GLC', 'Glasgow Central', 'GB', 55.8584, -4.2576],
      ['LIV', 'Liverpool Lime Street', 'GB', 53.4076, -2.9777], ['BRI', 'Bristol Temple Meads', 'GB', 51.4491, -2.5813],
      ['CDF', 'Cardiff Central', 'GB', 51.4757, -3.1791], ['PAR', 'Paris Gare du Nord', 'FR', 48.8809, 2.3553],
      ['LIL', 'Lille Europe', 'FR', 50.6393, 3.0755], ['LYS', 'Lyon Part-Dieu', 'FR', 45.7605, 4.8597],
      ['MRS', 'Marseille Saint-Charles', 'FR', 43.3027, 5.3806], ['NCE', 'Nice Ville', 'FR', 43.7046, 7.2619],
      ['BOD', 'Bordeaux Saint-Jean', 'FR', 44.8256, -0.5564], ['TLS', 'Toulouse Matabiau', 'FR', 43.6113, 1.4536],
      ['NTE', 'Nantes', 'FR', 47.2173, -1.5417], ['SXB', 'Strasbourg', 'FR', 48.585, 7.7342],
      ['BRU', 'Brussels Midi', 'BE', 50.8358, 4.3365], ['ANR', 'Antwerp Central', 'BE', 51.2172, 4.4211],
      ['AMS', 'Amsterdam Centraal', 'NL', 52.3789, 4.9003], ['RTD', 'Rotterdam Centraal', 'NL', 51.9244, 4.4699],
      ['LUX', 'Luxembourg', 'LU', 49.6, 6.1342], ['CGN', 'Cologne Hbf', 'DE', 50.943, 6.9589],
      ['FRA', 'Frankfurt Hbf', 'DE', 50.1071, 8.6638], ['STR', 'Stuttgart Hbf', 'DE', 48.7843, 9.1819],
      ['MUC', 'Munich Hbf', 'DE', 48.1402, 11.5583], ['NUE', 'Nuremberg Hbf', 'DE', 49.4456, 11.0825],
      ['LEJ', 'Leipzig Hbf', 'DE', 51.3455, 12.3821], ['DRS', 'Dresden Hbf', 'DE', 51.0404, 13.7321],
      ['BER', 'Berlin Hbf', 'DE', 52.5251, 13.3694], ['HAJ', 'Hanover Hbf', 'DE', 52.3768, 9.741],
      ['HAM', 'Hamburg Hbf', 'DE', 53.553, 10.0067], ['CPH', 'Copenhagen Central', 'DK', 55.6727, 12.5645],
      ['AAR', 'Aarhus H', 'DK', 56.1503, 10.2045], ['MMA', 'Malmo Central', 'SE', 55.6093, 13.0007],
      ['GOT', 'Gothenburg Central', 'SE', 57.7089, 11.9735], ['STO', 'Stockholm Central', 'SE', 59.3303, 18.0586],
      ['OSL', 'Oslo S', 'NO', 59.9109, 10.7523], ['ZRH', 'Zurich HB', 'CH', 47.3782, 8.5402],
      ['BSL', 'Basel SBB', 'CH', 47.5476, 7.5896], ['BRN', 'Bern', 'CH', 46.9489, 7.4391],
      ['GVA', 'Geneva Cornavin', 'CH', 46.2102, 6.1423], ['MIL', 'Milano Centrale', 'IT', 45.4862, 9.2042],
      ['TRN', 'Torino Porta Nuova', 'IT', 45.0618, 7.6785], ['VCE', 'Venezia Santa Lucia', 'IT', 45.441, 12.3205],
      ['BLQ', 'Bologna Centrale', 'IT', 44.5059, 11.3431], ['FLR', 'Firenze Santa Maria Novella', 'IT', 43.7764, 11.248],
      ['ROM', 'Roma Termini', 'IT', 41.901, 12.5015], ['NAP', 'Napoli Centrale', 'IT', 40.8529, 14.2724],
      ['VIE', 'Wien Hbf', 'AT', 48.1853, 16.3761], ['SZG', 'Salzburg Hbf', 'AT', 47.8129, 13.0457],
      ['INN', 'Innsbruck Hbf', 'AT', 47.2633, 11.401], ['PRG', 'Praha hlavni nadrazi', 'CZ', 50.0831, 14.4353],
      ['BRQ', 'Brno hlavni nadrazi', 'CZ', 49.1907, 16.6128], ['BTS', 'Bratislava hlavna stanica', 'SK', 48.1589, 17.1067],
      ['BUD', 'Budapest Keleti', 'HU', 47.5003, 19.0839], ['WAW', 'Warszawa Centralna', 'PL', 52.2288, 21.0033],
      ['KRK', 'Krakow Glowny', 'PL', 50.0674, 19.9476], ['POZ', 'Poznan Glowny', 'PL', 52.4025, 16.9118],
      ['WRO', 'Wroclaw Glowny', 'PL', 51.0988, 17.0365], ['LJU', 'Ljubljana', 'SI', 46.0581, 14.5108],
      ['ZAG', 'Zagreb Glavni kolodvor', 'HR', 45.8046, 15.9789], ['MAD', 'Madrid Atocha', 'ES', 40.4065, -3.6895],
      ['BCN', 'Barcelona Sants', 'ES', 41.3793, 2.1403], ['VLC', 'Valencia Joaquin Sorolla', 'ES', 39.4599, -0.3828],
      ['SVQ', 'Sevilla Santa Justa', 'ES', 37.3921, -5.9757], ['AGP', 'Malaga Maria Zambrano', 'ES', 36.7113, -4.4321],
      ['ZAZ', 'Zaragoza Delicias', 'ES', 41.6587, -0.9114],
    ],
  },
  {
    id: 'portugal', operator: 'Comboios de Portugal', speedKmh: 110, usdPerKm: 0.12,
    stations: [['LIS', 'Lisboa Oriente', 'PT', 38.7678, -9.0991], ['OPO', 'Porto Campanha', 'PT', 41.1488, -8.5856],
      ['CBR', 'Coimbra-B', 'PT', 40.225, -8.4406], ['FAO', 'Faro', 'PT', 37.0194, -7.9397]],
  },
  {
    id: 'ireland', operator: 'Irish Rail', speedKmh: 100, usdPerKm: 0.16,
    stations: [['DUB', 'Dublin Connolly', 'IE', 53.3531, -6.2459], ['BFS', 'Belfast Grand Central', 'GB', 54.5947, -5.9367],
      ['ORK', 'Cork Kent', 'IE', 51.9018, -8.4582], ['GWY', 'Galway', 'IE', 53.2736, -9.0469], ['LMK', 'Limerick Colbert', 'IE', 52.6587, -8.624]],
  },
  {
    id: 'finland', operator: 'VR', speedKmh: 120, usdPerKm: 0.14,
    stations: [['HEL', 'Helsinki Central', 'FI', 60.1719, 24.9414], ['TMP', 'Tampere', 'FI', 61.4983, 23.7731], ['TKU', 'Turku', 'FI', 60.4539, 22.2529]],
  },
  {
    id: 'turkey', operator: 'TCDD', speedKmh: 140, usdPerKm: 0.05,
    stations: [['IST', 'Istanbul Sogutlucesme', 'TR', 40.9918, 29.0379], ['ANK', 'Ankara Gar', 'TR', 39.9362, 32.8437],
      ['ESK', 'Eskisehir', 'TR', 39.7797, 30.5078], ['KYA', 'Konya', 'TR', 37.8646, 32.4747]],
  },
  {
    id: 'morocco', operator: 'ONCF', speedKmh: 130, usdPerKm: 0.08,
    stations: [['TNG', 'Tanger Ville', 'MA', 35.7717, -5.7848], ['RBA', 'Rabat Agdal', 'MA', 34.0027, -6.8558],
      ['CAS', 'Casa Voyageurs', 'MA', 33.5899, -7.5911], ['RAK', 'Marrakech', 'MA', 31.6305, -8.0163], ['FEZ', 'Fes', 'MA', 34.0466, -5.0053]],
  },
  {
    id: 'egypt', operator: 'Egyptian National Railways', speedKmh: 90, usdPerKm: 0.05,
    stations: [['CAI', 'Cairo Ramses', 'EG', 30.0626, 31.2469], ['ALX', 'Alexandria Misr', 'EG', 31.1926, 29.9058], ['LXR', 'Luxor', 'EG', 25.7, 32.6448], ['ASW', 'Aswan', 'EG', 24.0997, 32.8986]],
  },
  {
    id: 'japan', operator: 'JR Shinkansen', speedKmh: 215, usdPerKm: 0.2,
    stations: [['TYO', 'Tokyo', 'JP', 35.6812, 139.7671], ['NGO', 'Nagoya', 'JP', 35.1709, 136.8815], ['KYO', 'Kyoto', 'JP', 34.9858, 135.7588],
      ['OSA', 'Shin-Osaka', 'JP', 34.7335, 135.5003], ['UKB', 'Shin-Kobe', 'JP', 34.7062, 135.1956], ['OKJ', 'Okayama', 'JP', 34.6664, 133.9177],
      ['HIJ', 'Hiroshima', 'JP', 34.3977, 132.4757], ['FUK', 'Hakata', 'JP', 33.5897, 130.4207], ['KOJ', 'Kagoshima-Chuo', 'JP', 31.5838, 130.5412],
      ['SDJ', 'Sendai', 'JP', 38.2601, 140.8822], ['MOR', 'Morioka', 'JP', 39.7017, 141.1364], ['KIJ', 'Niigata', 'JP', 37.9121, 139.0617],
      ['KMQ', 'Kanazawa', 'JP', 36.578, 136.6478], ['NAG', 'Nagano', 'JP', 36.6432, 138.1886]],
  },
  {
    id: 'korea', operator: 'Korail KTX', speedKmh: 165, usdPerKm: 0.11,
    stations: [['SEL', 'Seoul', 'KR', 37.5547, 126.9707], ['DJN', 'Daejeon', 'KR', 36.3324, 127.4345], ['TAE', 'Dongdaegu', 'KR', 35.8793, 128.6285],
      ['PUS', 'Busan', 'KR', 35.1152, 129.0415], ['KWJ', 'Gwangju-Songjeong', 'KR', 35.1376, 126.7908]],
  },
  {
    id: 'taiwan', operator: 'Taiwan High Speed Rail', speedKmh: 200, usdPerKm: 0.13,
    stations: [['TPE', 'Taipei Main', 'TW', 25.0478, 121.517], ['TXG', 'Taichung HSR', 'TW', 24.112, 120.616], ['TNN', 'Tainan HSR', 'TW', 22.925, 120.2858], ['KHH', 'Kaohsiung Zuoying', 'TW', 22.6872, 120.3077]],
  },
  {
    id: 'china', operator: 'China Railway', speedKmh: 230, usdPerKm: 0.067,
    stations: [['BJS', 'Beijing South', 'CN', 39.8652, 116.3786], ['TSN', 'Tianjin', 'CN', 39.1354, 117.2101], ['TNA', 'Jinan West', 'CN', 36.668, 116.8915],
      ['NKG', 'Nanjing South', 'CN', 31.9686, 118.7985], ['SHA', 'Shanghai Hongqiao', 'CN', 31.1941, 121.3202], ['HGH', 'Hangzhou East', 'CN', 30.291, 120.213],
      ['WUH', 'Wuhan', 'CN', 30.607, 114.4244], ['CSX', 'Changsha South', 'CN', 28.1475, 113.0652], ['CAN', 'Guangzhou South', 'CN', 22.9886, 113.2691],
      ['SZX', 'Shenzhen North', 'CN', 22.6096, 114.0291], ['HKG', 'Hong Kong West Kowloon', 'HK', 22.3037, 114.165], ['CGO', 'Zhengzhou East', 'CN', 34.759, 113.779],
      ['XIY', 'Xi an North', 'CN', 34.3762, 108.9391], ['CTU', 'Chengdu East', 'CN', 30.6297, 104.1413], ['CKG', 'Chongqing North', 'CN', 29.609, 106.551]],
  },
  {
    id: 'india', operator: 'Indian Railways', speedKmh: 80, usdPerKm: 0.024,
    stations: [['DEL', 'New Delhi', 'IN', 28.6424, 77.2197], ['AGR', 'Agra Cantt', 'IN', 27.158, 77.99], ['JAI', 'Jaipur Junction', 'IN', 26.9196, 75.7878],
      ['LKO', 'Lucknow Charbagh', 'IN', 26.832, 80.9234], ['BPL', 'Bhopal Junction', 'IN', 23.2686, 77.4128], ['AMD', 'Ahmedabad Junction', 'IN', 23.0263, 72.6008],
      ['BOM', 'Mumbai Central', 'IN', 18.9696, 72.8194], ['PNQ', 'Pune Junction', 'IN', 18.5285, 73.8743], ['HYD', 'Secunderabad Junction', 'IN', 17.4337, 78.5016],
      ['BLR', 'KSR Bengaluru', 'IN', 12.978, 77.5695], ['MYS', 'Mysuru Junction', 'IN', 12.3164, 76.6455], ['MAA', 'Chennai Central', 'IN', 13.0825, 80.2755],
      ['CBE', 'Coimbatore Junction', 'IN', 10.9964, 76.9669], ['MDU', 'Madurai Junction', 'IN', 9.9199, 78.1101], ['COK', 'Ernakulam Junction', 'IN', 9.9691, 76.2909],
      ['TRV', 'Thiruvananthapuram Central', 'IN', 8.4875, 76.952], ['CCU', 'Howrah Junction', 'IN', 22.583, 88.3426], ['PAT', 'Patna Junction', 'IN', 25.6029, 85.1376]],
  },
  {
    id: 'us-northeast', operator: 'Amtrak', speedKmh: 105, usdPerKm: 0.24,
    stations: [['BOS', 'Boston South Station', 'US', 42.3519, -71.0552], ['PVD', 'Providence', 'US', 41.8295, -71.4134], ['NHV', 'New Haven Union Station', 'US', 41.2977, -72.9268],
      ['NYP', 'New York Penn Station', 'US', 40.7506, -73.9935], ['ALB', 'Albany-Rensselaer', 'US', 42.6416, -73.7411], ['PHL', 'Philadelphia 30th Street', 'US', 39.9557, -75.1819],
      ['BAL', 'Baltimore Penn Station', 'US', 39.3073, -76.6156], ['WAS', 'Washington Union Station', 'US', 38.8977, -77.0063], ['RVR', 'Richmond Staples Mill', 'US', 37.6176, -77.4973]],
  },
  {
    id: 'us-pacific', operator: 'Amtrak', speedKmh: 70, usdPerKm: 0.16,
    stations: [['SAN', 'San Diego Santa Fe Depot', 'US', 32.7169, -117.1695], ['LAX', 'Los Angeles Union Station', 'US', 34.0562, -118.2365], ['SBA', 'Santa Barbara', 'US', 34.4139, -119.6927]],
  },
  {
    id: 'us-midwest', operator: 'Amtrak', speedKmh: 85, usdPerKm: 0.14,
    stations: [['CHI', 'Chicago Union Station', 'US', 41.8787, -87.6403], ['MKE', 'Milwaukee Intermodal', 'US', 43.0345, -87.9171], ['DET', 'Detroit', 'US', 42.3678, -83.0725], ['STL', 'St. Louis Gateway', 'US', 38.6243, -90.2039]],
  },
  {
    id: 'us-cascades', operator: 'Amtrak', speedKmh: 75, usdPerKm: 0.15,
    stations: [['SEA', 'Seattle King Street', 'US', 47.5984, -122.3302], ['PDX', 'Portland Union Station', 'US', 45.529, -122.6768], ['VAC', 'Vancouver Pacific Central', 'CA', 49.2737, -123.0979]],
  },
  {
    id: 'us-florida', operator: 'Brightline', speedKmh: 110, usdPerKm: 0.2,
    stations: [['MIA', 'Miami Central', 'US', 25.7787, -80.1957], ['FLL', 'Fort Lauderdale', 'US', 26.1263, -80.1457], ['PBI', 'West Palm Beach', 'US', 26.7153, -80.0547], ['MCO', 'Orlando Airport Station', 'US', 28.413, -81.305]],
  },
  {
    id: 'canada', operator: 'VIA Rail', speedKmh: 100, usdPerKm: 0.17,
    stations: [['YTO', 'Toronto Union', 'CA', 43.6453, -79.3806], ['YOW', 'Ottawa', 'CA', 45.4164, -75.6517], ['YMQ', 'Montreal Central', 'CA', 45.4999, -73.5665], ['YQB', 'Quebec Gare du Palais', 'CA', 46.8174, -71.2141]],
  },
  {
    id: 'australia', operator: 'NSW TrainLink', speedKmh: 80, usdPerKm: 0.09,
    stations: [['SYD', 'Sydney Central', 'AU', -33.8832, 151.2065], ['CBR', 'Canberra', 'AU', -35.3193, 149.149], ['MEL', 'Melbourne Southern Cross', 'AU', -37.8184, 144.9525], ['BNE', 'Brisbane Roma Street', 'AU', -27.4655, 153.0189]],
  },
  {
    id: 'java', operator: 'Kereta Api Indonesia', speedKmh: 85, usdPerKm: 0.05,
    stations: [['JKT', 'Jakarta Gambir', 'ID', -6.1767, 106.8306], ['BDO', 'Bandung', 'ID', -6.9147, 107.6023], ['YOG', 'Yogyakarta', 'ID', -7.7891, 110.3634], ['SUB', 'Surabaya Gubeng', 'ID', -7.2653, 112.752]],
  },
  {
    id: 'vietnam', operator: 'Vietnam Railways', speedKmh: 52, usdPerKm: 0.04,
    stations: [['HAN', 'Hanoi', 'VN', 21.0245, 105.8412], ['VII', 'Vinh', 'VN', 18.687, 105.665], ['HUI', 'Hue', 'VN', 16.4565, 107.5785], ['DAD', 'Da Nang', 'VN', 16.0717, 108.2093], ['NHA', 'Nha Trang', 'VN', 12.2484, 109.184], ['SGN', 'Saigon', 'VN', 10.7823, 106.6773]],
  },
  {
    id: 'saudi', operator: 'Haramain High Speed Railway', speedKmh: 190, usdPerKm: 0.11,
    stations: [['MKX', 'Makkah', 'SA', 21.4184, 39.7887], ['JED', 'Jeddah Sulaymaniyah', 'SA', 21.4794, 39.2415], ['MED', 'Madinah', 'SA', 24.476, 39.697]],
  },
];

/** Main long-distance operator in each country of the European network. */
const EUROPE: Record<string, string> = {
  GB: 'National Rail', FR: 'SNCF', BE: 'SNCB', NL: 'NS', LU: 'CFL', DE: 'Deutsche Bahn', DK: 'DSB', SE: 'SJ', NO: 'Vy', CH: 'SBB', IT: 'Trenitalia',
  AT: 'OBB', CZ: 'Ceske drahy', SK: 'ZSSK', HU: 'MAV', PL: 'PKP Intercity', SI: 'SZ', HR: 'HZPP', ES: 'Renfe',
};
/** Cities Eurostar links with each other. */
const EUROSTAR = new Set(['LON', 'PAR', 'LIL', 'BRU', 'ANR', 'RTD', 'AMS', 'CGN']);

export function railOperator(network: RailNetwork, from: { code?: string; countryCode: string }, to: { code?: string; countryCode: string }): string {
  if (network.id !== 'europe') return network.operator;
  const [a, b] = [EUROPE[from.countryCode]!, EUROPE[to.countryCode]!];
  if (a === b) return a;
  if (EUROSTAR.has(from.code!) && EUROSTAR.has(to.code!)) return 'Eurostar';
  // Every train between Britain and the mainland is a Eurostar.
  if (from.countryCode === 'GB') return from.code === 'LON' ? `Eurostar and ${b}` : `${a} and Eurostar`;
  if (to.countryCode === 'GB') return to.code === 'LON' ? `${a} and Eurostar` : `Eurostar and ${b}`;
  return `${a} and ${b}`;
}
