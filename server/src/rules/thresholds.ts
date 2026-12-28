/**
 * Every number that shapes a journey lives in this file.
 *
 * To change one, edit the default here or set the environment variable of the
 * same name with a RULE_ prefix, e.g. `walkMaxKm` is RULE_WALK_MAX_KM and
 * `internationalCheckInMin` is RULE_INTERNATIONAL_CHECK_IN_MIN.
 */

export interface ModeThresholds {
  // Distance bands, straight-line km. Each is the upper end of its band.
  walkMaxKm: number;
  cabHopMaxKm: number;
  localMaxKm: number;
  mediumMaxKm: number;

  // Connector legs: getting to or from an airport or station, usually with luggage.
  connectorWalkMaxKm: number;

  // Hard limits. A mode is never used outside these, however few options are left.
  walkLimitKm: number;
  cabLimitKm: number;
  transitLimitKm: number;
  trainMinKm: number;
  trainLimitKm: number;
  flightMinKm: number;
  /** The same where the sea is in the way, such as Helsinki to Tallinn. Only for direct flights. */
  waterFlightMinKm: number;
  /** From here up, a trip to or from a bare city name flies if it can. */
  cityFlightMinKm: number;

  /** Longest wait for the first service, or before a flight after the last one, that still beats a cab. */
  transitWaitMaxMin: number;

  // How far to look for a hub.
  stationSearchKm: number;
  airportSearchKm: number;
  /** Used only when there is no airport within airportSearchKm. */
  remoteAirportSearchKm: number;
  /** How many airports to compare at each end. */
  airportCandidates: number;
}

export const DEFAULT_MODE_THRESHOLDS: ModeThresholds = {
  walkMaxKm: 1.2, //        up to 1.2 km      walk (about 15 to 20 minutes)
  cabHopMaxKm: 5, //        1.2 to 5 km       cab, then transit
  localMaxKm: 60, //        5 to 60 km        transit, then cab
  mediumMaxKm: 500, //      60 to 500 km      train, then coach or transit, then cab
  //                        over 500 km       flight, then train

  connectorWalkMaxKm: 0.8,

  walkLimitKm: 4,
  cabLimitKm: 350,
  transitLimitKm: 500,
  trainMinKm: 40,
  trainLimitKm: 1500,
  flightMinKm: 100,
  waterFlightMinKm: 30,
  cityFlightMinKm: 200,

  transitWaitMaxMin: 45,

  stationSearchKm: 40,
  airportSearchKm: 150,
  remoteAirportSearchKm: 350,
  airportCandidates: 3,
};

export interface TimingBuffers {
  /** At the airport before a flight: bag drop, security, boarding. */
  domesticCheckInMin: number;
  internationalCheckInMin: number;
  /** After landing: taxiing, passport control, bags. */
  domesticArrivalMin: number;
  internationalArrivalMin: number;
  /** At a railway station. */
  stationBoardingMin: number;
  stationExitMin: number;
  /** Between reaching the destination and starting a same-day return. */
  minimumStayMin: number;
  /** Notice needed when leaving today. */
  sameDayNoticeMin: number;
  /** A trip by train or flight that must arrive by a set time aims to be this early. */
  deadlineCushionMin: number;
}

export const DEFAULT_TIMING_BUFFERS: TimingBuffers = {
  domesticCheckInMin: 90,
  internationalCheckInMin: 150,
  domesticArrivalMin: 30,
  internationalArrivalMin: 60,
  stationBoardingMin: 20,
  stationExitMin: 10,
  minimumStayMin: 120,
  sameDayNoticeMin: 30,
  deadlineCushionMin: 30,
};

/**
 * How late a traveller can be and still get on, used to show how late each step
 * can run. These are common limits, not any one airline's, and have no
 * environment variables. The times above are what the plan allows for.
 */
export const LATE_LIMITS = {
  /** Bag drop usually closes this long before the flight. */
  domesticBagDropMin: 45,
  internationalBagDropMin: 60,
  trainDoorsMin: 5,
  /** The shortest change of plane that is usually sold. */
  domesticChangeMin: 45,
  internationalChangeMin: 60,
  /** With separate tickets, bags are collected and dropped off again. */
  separateTicketsChangeMin: 120,
  /** Less to spare than this is marked as tight. */
  tightMin: 30,
};

export function envName(key: string): string {
  return `RULE_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`;
}

function withOverrides<T extends object>(defaults: T, env: NodeJS.ProcessEnv): T {
  const result = { ...defaults } as Record<string, number>;
  for (const key of Object.keys(defaults)) {
    const raw = env[envName(key)];
    if (raw === undefined || raw.trim() === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${envName(key)} must be a number of zero or more, but is "${raw}".`);
    }
    result[key] = value;
  }
  return result as T;
}

export function loadModeThresholds(env: NodeJS.ProcessEnv = process.env): ModeThresholds {
  const t = withOverrides(DEFAULT_MODE_THRESHOLDS, env);
  const bands = [t.walkMaxKm, t.cabHopMaxKm, t.localMaxKm, t.mediumMaxKm];
  if (bands.some((km, i) => i > 0 && km < bands[i - 1]!)) {
    throw new Error('Mode thresholds must not decrease: walkMaxKm, cabHopMaxKm, localMaxKm, mediumMaxKm.');
  }
  if (!Number.isInteger(t.airportCandidates) || t.airportCandidates < 1) {
    throw new Error('RULE_AIRPORT_CANDIDATES must be a whole number of at least 1.');
  }
  return t;
}

export function loadTimingBuffers(env: NodeJS.ProcessEnv = process.env): TimingBuffers {
  return withOverrides(DEFAULT_TIMING_BUFFERS, env);
}
