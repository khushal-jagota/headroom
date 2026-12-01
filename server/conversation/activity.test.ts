/**
 * The one rule for "what is the agent doing". Before it, the server had 3 copies, the web 8 and
 * the iPhone 6, and a running turn with an open ask read as Working, Waiting and Needs you at
 * once. Each row is a case where the copies disagreed or a state they missed.
 */
import { expect, test } from 'vitest';
import { activity_holds_work, conversation_activity } from './activity.ts';

const none = {
  turn_running: false,
  open_ask: false,
  turn_starting: false,
  live_background_task: false,
  last_turn_failed: false,
};
test.each([
  ['a running turn', { turn_running: true }, 'working', true],
  [
    'a running turn with an open ask',
    { turn_running: true, open_ask: true },
    'waiting_for_you',
    true,
  ],
  ['a reserved turn that has not started', { turn_starting: true }, 'starting', true],
  ['a background task after the turn', { live_background_task: true }, 'background', true],
  [
    'a running turn outranks a background task',
    { turn_running: true, live_background_task: true },
    'working',
    true,
  ],
  ['a failed last turn at rest', { last_turn_failed: true }, 'failed', false],
  [
    'a background task outranks a failed last turn',
    { live_background_task: true, last_turn_failed: true },
    'background',
    true,
  ],
  ['nothing', {}, 'idle', false],
] as const)('%s', (_name, facts, activity, holds) => {
  const value = conversation_activity({ ...none, ...facts });
  expect(value).toBe(activity);
  expect(activity_holds_work(value)).toBe(holds);
});
