import type { Beta } from '@anthropic-ai/sdk/resources/beta';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Booking, Itinerary } from '../../shared/types.ts';
import { Assistant, createAssistant, type AskModel, type AssistantOptions } from '../src/assistant/assistant.ts';
import { TripActions, type Trip } from '../src/assistant/tripActions.ts';
import { openChecklist, reportSegment } from '../src/booking/checklist.ts';
import { Store } from '../src/booking/store.ts';
import { inDays, makePlanner, planTrip, trip } from './helpers.ts';

afterEach(() => void vi.restoreAllMocks());

type Block = Beta.Messages.BetaContentBlock;
const says = (text: string) => ({ stop_reason: 'end_turn' as const, content: [{ type: 'text', text } as Block] });
let calls = 0;
const uses = (name: string, input: object) => ({ stop_reason: 'tool_use' as const, content: [{ type: 'tool_use', id: `call_${++calls}`, name, input } as Block] });

/** A model that gives these answers in turn, and remembers what it was sent. */
function model(...answers: (Awaited<ReturnType<AskModel>> | Error)[]) {
  const requests: Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const ask: AskModel = async (request) => {
    requests.push(structuredClone(request));
    const next = answers.shift() ?? says('Done.');
    if (next instanceof Error) throw next;
    return next;
  };
  return { requests, helper: (options?: AssistantOptions) => new Assistant(ask, options) };
}

async function planned() {
  const store = new Store();
  const itinerary = await planTrip(trip('newYork', 'london'));
  store.saveItinerary(itinerary);
  const planner = makePlanner();
  const actions = (on: Trip = { itinerary }) => new TripActions(on, { store, planner, checkPrice: async (b) => b, replan: async () => itinerary });
  return { store, itinerary, actions };
}
const result = (request: Beta.Messages.MessageCreateParamsNonStreaming) => (request.messages.at(-1)!.content as Beta.Messages.BetaToolResultBlockParam[])[0]!;

describe('the booking helper', () => {
  it('changes the flight on request, and the saved trip with it', async () => {
    const { store, itinerary, actions } = await planned();
    const other = itinerary.journeys[0]!.flightOptions!.find((o) => o.id !== itinerary.journeys[0]!.flightOptionId)!;
    const { requests, helper } = model(uses('choose_flight', { option_id: other.id }), says('You are on the other flight now.'));
    const now = actions();
    expect((await helper().reply(now, 'Use the other flight')).reply).toBe('You are on the other flight now.');
    expect(now.changed).toBe(true);
    expect(store.itinerary(itinerary.id)!.journeys[0]!.flightOptionId).toBe(other.id);
    expect(result(requests[1]!)).not.toHaveProperty('is_error');
  });

  it('only ever adds to the conversation, and sends the trip again only when it changed', async () => {
    const { actions } = await planned();
    const { requests, helper } = model(says('One.'), says('Two.'));
    const assistant = helper();
    const { conversationId } = await assistant.reply(actions(), 'First');
    await assistant.reply(actions(), 'Second', conversationId);
    expect(requests[1]!.messages.slice(0, 1)).toEqual(requests[0]!.messages);
    expect(JSON.stringify(requests[0]!.messages)).toContain('<trip>');
    expect(requests[1]!.messages.at(-1)!.content).toEqual([{ type: 'text', text: 'Second' }]);
  });

  it('tells the model what was wrong with a request, instead of failing', async () => {
    const { actions } = await planned();
    const { requests, helper } = model(uses('choose_flight', { option_id: 'nope' }), uses('change_trip', { depart_date: 'soon' }), uses('buy_ticket', {}), uses('change_trip', { depart_date: '2020-01-01' }), says('That did not work.'));
    const now = actions();
    await helper().reply(now, 'Try');
    expect(requests.slice(1).map((r) => result(r).is_error)).toEqual([true, true, true, true]);
    expect(result(requests[4]!).content).toContain('already passed');
    expect(now.changed).toBe(false);
  });

  it('plans another day with everything else kept', async () => {
    const { store, itinerary, actions } = await planned();
    const { helper } = model(uses('change_trip', { depart_date: inDays(41), adults: 2 }));
    const now = actions();
    await helper().reply(now, 'A day later, for two');
    const next = (now.trip as { itinerary: Itinerary }).itinerary;
    expect(next.request).toMatchObject({ departDate: inDays(41), travellers: { adults: 2, children: 0, infants: 0 }, origin: itinerary.request.origin });
    expect(store.itinerary(next.id)).toBeDefined();
  });

  it('cannot change a plan that is being booked, and marks only the current step', async () => {
    const { store, itinerary, actions } = await planned();
    const booking = openChecklist(itinerary);
    store.saveBooking(booking);
    const steps = booking.segments.filter((r) => r.status === 'to_book');
    const { requests, helper } = model(
      uses('switch_ride', { part_id: steps[0]!.segmentId }), uses('mark_part', { part_id: steps[1]!.segmentId, outcome: 'booked' }),
      uses('mark_part', { part_id: steps[0]!.segmentId, outcome: 'booked', reference: 'SECRET1', paid_amount: 512.5, paid_currency: 'USD' }),
    );
    const now = actions({ booking });
    await helper().reply(now, 'I booked the flight for 512.50, reference SECRET1');
    expect(requests.slice(1).map((r) => result(r).is_error ?? false)).toEqual([true, true, false]);
    expect(store.booking(booking.id)!.segments[0]).toMatchObject({ status: 'marked_booked', confirmationId: 'SECRET1', paid: { amountMinor: 51250, currency: 'USD' } });
    expect(result(requests[3]!).content).not.toContain('SECRET1');
  });

  it('looks for a new plan only after a part was not available', async () => {
    const { store, itinerary, actions } = await planned();
    const booking: Booking = openChecklist(itinerary);
    store.saveBooking(booking);
    await expect(actions({ booking }).run('find_new_plan', {})).rejects.toThrow('No part of this trip');
    reportSegment(booking, booking.segments[0]!.segmentId, { outcome: 'unavailable' });
    store.saveBooking(booking);
    const now = actions({ booking });
    await now.run('find_new_plan', {});
    expect('itinerary' in now.trip).toBe(true);
  });

  it('answers in words when the model fails, declines or never stops, and the next question works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions } = await planned();
    const { requests, helper } = model(new Error('overloaded'), { stop_reason: 'refusal', content: [] }, says('Fine.'));
    const assistant = helper();
    const first = await assistant.reply(actions(), 'One');
    expect(first.reply).toContain('cannot answer right now');
    expect((await assistant.reply(actions(), 'Two', first.conversationId)).reply).toContain('cannot help with that');
    expect((await assistant.reply(actions(), 'Three', first.conversationId)).reply).toBe('Fine.');
    // The failed exchanges are gone, and the trip is sent again.
    expect(requests[2]!.messages).toHaveLength(1);
    expect(JSON.stringify(requests[2]!.messages)).toContain('<trip>');

    const endless = model(...Array.from({ length: 20 }, () => uses('compare_week', {})));
    expect((await endless.helper().reply(actions(), 'Go')).reply).toContain('reasonable number of steps');
    expect(endless.requests).toHaveLength(8);
  });

  it('stops at the daily limit until the next day', async () => {
    const { actions } = await planned();
    let now = Date.now();
    const { requests, helper } = model();
    const assistant = helper({ dailyLimit: 1, now: () => now });
    await assistant.reply(actions(), 'One');
    expect((await assistant.reply(actions(), 'Two')).reply).toContain('as many questions as it can today');
    now += 86_400_000;
    await assistant.reply(actions(), 'Three');
    expect(requests).toHaveLength(2);
  });

  it('is off without a key', () => {
    expect(createAssistant({})).toBeUndefined();
    expect(createAssistant({ ANTHROPIC_API_KEY: 'k' })).toBeInstanceOf(Assistant);
    expect(() => createAssistant({ ANTHROPIC_API_KEY: 'k', ASSISTANT_DAILY_LIMIT: 'many' })).toThrow('whole number');
  });
});
