import type { AppConfig, Itinerary, PriceWatch } from '../../shared/types.ts';
import { tripKey } from '../../shared/trip.ts';

export const watchOf = (watches: PriceWatch[], { request }: Itinerary) => watches.find((w) => tripKey(w.request) === tripKey(request));

/** What tracking does here. The daily check and its email depend on how the server is set up. */
export const trackingText = (config: Pick<AppConfig, 'dailyPrices' | 'email'>, confirmed: boolean) =>
  (config.dailyPrices ? `Checked once a day.${config.email === 'smtp' ? ` You get an email when the price drops by 5% or more${confirmed ? '' : ', once your email address is confirmed'}.` : ''}` : 'Checked again when you open My trips.');

/** Keeps an eye on the lowest price of the flights in this trip. */
export function PriceTracker({ on, confirmed, config, busy, onChange }: { on: boolean; confirmed: boolean; config: AppConfig; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="tracker">
      <label>
        <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><b>Track this price</b><small>{on && 'On. '}{trackingText(config, confirmed)}</small></span>
      </label>
    </div>
  );
}
