import { workDuration, workEndTimes } from '../src/lib/conversation/view/workTime';
import type { ConversationViewRow, ConversationViewTurn } from '../src/lib/conversation/view/contracts';
import { expect, it } from 'vitest';
import { backgroundWorkSentence, backgroundTasksAfterTheTurn } from '../src/lib/conversation/transcript';

const task = { task_id: 't1', task_description: 'Review the diff' };

it('names the remaining task and counts until the last one finishes', () => {
  const status = { activity: 'background' as const, background_tasks: [task] };
  expect(backgroundTasksAfterTheTurn(status).map(t => backgroundWorkSentence([t.task_description])))
    .toEqual(['Background work running: Review the diff']);
  expect(backgroundTasksAfterTheTurn({ ...status, activity: 'working' })).toEqual([]);

  const turn = { kind: 'turn', key: 'first', started_at_unix_milliseconds: 10_000, duration_seconds: 4 } as ConversationViewTurn;
  const row = (row_kind: ConversationViewRow['row_kind'], created_at: number, turn_key: string | null) =>
    ({ kind: 'row', row_kind, created_at, turn_key } as ConversationViewRow);
  const ends = workEndTimes([
    turn, row('turn_ended', 14, 'first'), row('background_task_ended', 19, null),
    row('background_task_ended', 30, null), { ...turn, key: 'second' }, row('background_task_ended', 42, 'second')
  ]);
  expect(workDuration(turn, ends)).toBe(20);
});
