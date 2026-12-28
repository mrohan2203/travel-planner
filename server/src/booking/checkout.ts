/**
 * The simulated checkout: a pretend payment for the whole trip, then the booking agent books every part with pretend
 * providers. No money moves, no company is told, and no card number reaches this server.
 */
import { randomUUID } from 'node:crypto';
import { cardName, type TestCard } from '../../../shared/testCards.ts';
import type { Booking, Itinerary, Traveler } from '../../../shared/types.ts';
import type { BookingAgent } from './bookingAgent.ts';

/** Pays for the trip and books it. When a part cannot be booked, the agent cancels the others and the payment is voided. */
export async function payAndBook(agent: BookingAgent, itinerary: Itinerary, traveler: Traveler, card: TestCard): Promise<Booking> {
  const booking = agent.open(itinerary, traveler);
  booking.payment = { id: `TEST-PAY-${randomUUID().slice(0, 8).toUpperCase()}`, at: new Date().toISOString(), amount: itinerary.totalFare, card: cardName(card), status: 'paid' };
  await agent.run(booking);
  for (const record of booking.segments) if (record.confirmationId) record.confirmationId = `TEST-${record.confirmationId}`;
  if (booking.status === 'confirmed') booking.totalFare = itinerary.totalFare;
  else booking.payment.status = 'voided';
  return booking;
}
