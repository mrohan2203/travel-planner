/** One search on SerpApi (serpapi.com), which reads Google Flights. Errors never include the URL, because it holds the key. */
import type { Cabin, Travellers } from '../../../../shared/types.ts';
export async function askSerpApi<T extends { error?: string }>(params: URLSearchParams, key: string): Promise<T> {
  const url = new URL('https://serpapi.com/search.json');
  url.search = params.toString();
  url.searchParams.set('api_key', key);
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error('SerpApi could not be reached.');
  }
  const answer = (await response.json().catch(() => ({}))) as T;
  // "No results" also arrives as an error, but it is a real answer.
  if (answer.error && /returned any results/i.test(answer.error)) return {} as T;
  if (!response.ok || answer.error) throw new Error(`SerpApi answered ${response.status}: ${answer.error ?? 'no details'}`);
  return answer;
}

/** Google's own numbers for the cabins. */
export const TRAVEL_CLASS: Record<Cabin, string> = { economy: '1', premium: '2', business: '3', first: '4' };

/** Who is travelling, as SerpApi asks for it. Prices then cover everyone. */
export const passengers = ({ adults, children, infants }: Travellers): Record<string, string> => ({
  adults: String(adults), ...(children ? { children: String(children) } : {}), ...(infants ? { infants_on_lap: String(infants) } : {}),
});
