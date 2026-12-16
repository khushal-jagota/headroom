import { describe, expect, it } from 'vitest';
import { backgroundWorkSentence, backgroundTasksAfterTheTurn } from '../src/lib/conversation/transcript';

const task = { task_id: 't1', task_description: 'Review the diff' };

describe('background work', () => {
  it('lists each task while the agent works in the background, named by its description', () => {
    const status = { activity: 'background' as const, background_tasks: [task] };
    expect(backgroundTasksAfterTheTurn(status).map(t => backgroundWorkSentence([t.task_description])))
      .toEqual(['Background work running: Review the diff']);
    expect(backgroundTasksAfterTheTurn({ ...status, activity: 'working' })).toEqual([]);
  });
});
