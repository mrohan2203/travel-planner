import { useState } from 'react';
import type { Itinerary, Journey } from '../../shared/types.ts';
import { journeyName } from '../../shared/trip.ts';
import { TravelCard } from './TravelCard.tsx';
import { pickUpMessage, toCalendar } from '../../shared/share.ts';

/** Puts the trip in the traveller's calendar, or in a message to whoever is picking them up. */
export function SaveShare({ itinerary, references }: { itinerary: Itinerary; references?: Record<string, string> }) {
  const [said, setSaid] = useState('');
  const save = () => {
    const url = URL.createObjectURL(new Blob([toCalendar(itinerary, references)], { type: 'text/calendar' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'trip.ics';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setSaid('Saved trip.ics. Open it to add the trip to your calendar.');
  };
  const share = async (journey: Journey) => {
    const text = pickUpMessage(journey);
    try {
      if (navigator.share && matchMedia('(hover: none)').matches) {
        await navigator.share({ text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setSaid('Copied. Paste it into a message.');
    } catch (e) {
      // Closing the share sheet is not a failure.
      if ((e as Error).name !== 'AbortError') setSaid('It could not be copied.');
    }
  };
  return (
    <div className="save-share">
      <button type="button" className="secondary" onClick={save}>Add to calendar</button>
      {itinerary.journeys.map((j) => (
        <button key={j.direction} type="button" className="secondary" onClick={() => void share(j)}>
          {itinerary.journeys.length === 1 ? 'Copy pick-up message' : itinerary.request.tripType === 'multi-city' ? `Pick-up message, ${journeyName(j.direction, itinerary.request).toLowerCase()}` : j.direction === 'outbound' ? 'Pick-up message, going' : 'Pick-up message, return'}
        </button>
      ))}
      <TravelCard itinerary={itinerary} references={references} />
      <p role="status">{said}</p>
    </div>
  );
}
