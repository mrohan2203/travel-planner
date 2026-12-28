/**
 * Where to check the rules for changing planes in a country. The app never says
 * whether a traveller needs a visa, because that depends on their passport and
 * changes often. The notes were checked against these pages on 26 December 2026.
 */
import { SCHENGEN } from '../../../shared/schengen.ts';
import type { BorderNote } from '../../../shared/types.ts';

export { SCHENGEN };

const OFFICIAL: Record<string, BorderNote> = {
  US: {
    text: 'Everyone goes through US passport control, even only to change planes. Most travellers who are not US citizens need a visa or an ESTA.',
    link: { url: 'https://travel.state.gov/content/travel/en/us-visas/other-visa-categories/transit.html', label: 'US State Department: transit' },
  },
  GB: {
    text: 'Some passports need a visa to change planes in the UK. It also depends on whether you pass UK border control.',
    link: { url: 'https://www.gov.uk/check-uk-visa', label: 'GOV.UK: check if you need a visa' },
  },
  CA: {
    text: 'Depending on your passport, you may need a transit visa or an eTA to change planes in Canada.',
    link: { url: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/transit.html', label: 'Government of Canada: transit' },
  },
};
const SCHENGEN_LINK = { url: 'https://home-affairs.ec.europa.eu/policies/schengen/visa-policy_en', label: 'European Commission: visa policy' };
const ANYWHERE = { url: 'https://www.iata.org/en/travel-centre/', label: 'IATA Travel Centre: rules by passport' };

/**
 * Neighbours whose land border is closed to travellers, so no cab, bus or train
 * may cross it. Checked in December 2026. Armenia and Turkey are left out,
 * because a partial opening was expected.
 */
const CLOSED_BORDERS = new Set(['AM-AZ', 'BY-UA', 'DZ-MA', 'FI-RU', 'IL-LB', 'IL-SY', 'IN-PK', 'KH-TH', 'KP-KR', 'RU-UA']);
export const borderClosed = (a: string, b: string): boolean => CLOSED_BORDERS.has([a, b].sort().join('-'));

const names = new Intl.DisplayNames('en', { type: 'region' });
export const countryName = (code: string): string => names.of(code) ?? code;

/** Changing planes in `country`, arriving from one country and leaving for another. */
export function transitNote(country: string, from: string, to: string): BorderNote {
  if (SCHENGEN.has(country)) {
    return {
      text: SCHENGEN.has(from) || SCHENGEN.has(to)
        ? 'One of these flights is within the Schengen area, so you go through passport control here. An airport transit visa is not enough if your passport needs a visa.'
        : 'Some passports need an airport transit visa to change planes in the Schengen area.',
      link: SCHENGEN_LINK,
    };
  }
  return OFFICIAL[country] ?? { text: `The rules for changing planes in ${countryName(country)} depend on your passport.`, link: ANYWHERE };
}

export const entryRules = (country: string): BorderNote =>
  ({ text: `Check what your passport needs to enter ${countryName(country)}, unless you are a citizen.`, link: country === 'GB' ? OFFICIAL.GB!.link : ANYWHERE });
