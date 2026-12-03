import { expect, test } from 'vitest';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import { scratch_owner } from './worker_launch.ts';

const start = (identity: [string, string][]) =>
  ({
    role_materials: { identity_environment_variables: identity },
  }) as unknown as ResolvedConversationStart;

// Gap: scratch followed worker_ticket_id alone, so Managers launched without a TMPDIR.
test('scratch belongs to a Worker or a Manager, never the Chief', () => {
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'worker'],
        ['PLAN_TICKET_ID', 't_1'],
      ]),
    ),
  ).toBe('t_1');
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_1'],
      ]),
    ),
  ).toBe('m_1');
  expect(scratch_owner(start([['PLAN_ACTOR', 'chief']]))).toBeNull();
});
