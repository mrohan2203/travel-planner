import { useState } from 'react';
import type { Itinerary, Journey, TripRequest } from '../../shared/types.ts';
import { BestDay } from './BestDay.tsx';
import { MeetThere } from './MeetThere.tsx';
import { Race } from './Race.tsx';
import { StopOver } from './StopOver.tsx';
import type { HourValue } from './TripExtras.tsx';

type Way = 'days' | 'race' | 'stay' | 'meet';

/** Two flights on offer can race. So can a train and a plane, on a trip that suits both. */
const canRace = ({ journeys: [journey] }: Itinerary) => (journey!.flightOptions?.length ?? 0) > 1 || (kmBetween(journey!) >= 100 && kmBetween(journey!) <= 1500);
const kmBetween = ({ segments }: Journey) => segments.reduce((sum, s) => sum + s.distanceKm, 0);

/** Other ways to make the trip, in one row. Each opens below it and keeps what it found. */
export function Explore({ itinerary, value, busy, onChoose }: { itinerary: Itinerary; value: HourValue; busy: boolean; onChoose: (request: TripRequest) => void }) {
  const [open, setOpen] = useState<Way>();
  const [used, setUsed] = useState<Way[]>([]);
  const ways: { way: Way; name: string; about: string }[] = [
    { way: 'days', name: 'Compare days', about: 'Whole trip, 7 days' },
    ...(canRace(itinerary) ? [{ way: 'race' as const, name: 'Race your routes', about: 'Two ways, side by side' }] : []),
    ...(itinerary.stopovers ? [{ way: 'stay' as const, name: 'Stay on the way', about: '1 to 3 nights in a city' }] : []),
    { way: 'meet', name: 'Meet someone there', about: 'They start elsewhere' },
  ];
  const toggle = (way: Way) => {
    setOpen(open === way ? undefined : way);
    if (!used.includes(way)) setUsed([...used, way]);
  };
  return (
    <>
      <div className="explore" role="group" aria-label="Other ways to make this trip">
        {ways.map(({ way, name, about }) => (
          <button key={way} type="button" aria-expanded={open === way} disabled={busy} onClick={() => toggle(way)}><b>{name}</b><span>{about}</span></button>
        ))}
      </div>
      {used.map((way) => (
        <div key={way} hidden={open !== way}>
          {way === 'days' ? <BestDay itinerary={itinerary} busy={busy} value={value} onChoose={onChoose} />
            : way === 'race' ? <Race itinerary={itinerary} /> : way === 'stay' ? <StopOver itinerary={itinerary} busy={busy} onChoose={onChoose} /> : <MeetThere itinerary={itinerary} />}
        </div>
      ))}
    </>
  );
}
