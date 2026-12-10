// Distinct risk: every screen and the CLI show this one rule. A wrong precedence puts a Ticket
// under the wrong heading everywhere at once. The rule is pure, so a table proves it. The rows
// marked "was split" are the overlaps where the server, web and iPhone copies disagreed.
import { expect, test } from 'vitest';
import { messageOwnerIsLive, ticket_presentation } from './logic.ts';

const owner = { kind: 'owner', id: 'owner' };
const chief = { kind: 'chief', id: 'chief' };
const quiet = {
  signal: { working: false, message_for_owner: false },
  awaiting_answer: false,
  last_turn_failed: false,
};
const message = { ...quiet, signal: { working: false, message_for_owner: true } };
const asking = { ...quiet, awaiting_answer: true };
const working = { ...quiet, signal: { working: true, message_for_owner: false } };
const failed = { ...quiet, last_turn_failed: true };
const live = {
  stage: 'needs_plan',
  terminal: false,
  is_backlogged: false,
  ceiling_holder: owner,
  stage_ownership: 'agent',
  gating_field: 'plan',
  blocked: false,
};
const parkedForAgent = { ...live, ticket_status: 'awaiting_approval', ceiling_holder: chief };

test.each([
  [
    'integrity error wins over backlog',
    { integrity_error: {}, is_backlogged: true },
    null,
    'errored',
    'errored',
  ],
  [
    'backlog wins over an owner proposal and a message',
    { ...live, is_backlogged: true, ticket_status: 'awaiting_approval' },
    message,
    'backlog',
    'backlog',
  ],
  [
    'backlog wins over done',
    { ...live, is_backlogged: true, terminal: true },
    null,
    'backlog',
    'backlog',
  ],
  [
    'done wins over an owner proposal and a message',
    { ...live, terminal: true, ticket_status: 'awaiting_approval' },
    message,
    'done',
    'done',
  ],
  [
    'stage done is terminal without the flag',
    { ...live, stage: 'done', terminal: undefined },
    asking,
    'done',
    'done',
  ],
  [
    'owner proposal',
    { ...live, ticket_status: 'awaiting_approval' },
    working,
    'awaiting_approval',
    'owner_approval',
  ],
  [
    'waiting ask',
    { ...live, ticket_status: 'agent_owned' },
    asking,
    'awaiting_answer',
    'owner_answer',
  ],
  [
    'paired Stage',
    { ...live, ticket_status: 'empty', stage_ownership: 'paired' },
    quiet,
    'assigned',
    'owner_stage',
  ],
  [
    'unread message is a row mark in lists, a word in needs',
    { ...live, ticket_status: 'agent_owned' },
    message,
    'agent',
    'owner_reply',
  ],
  ['agent proposal', parkedForAgent, quiet, 'status_awaiting_approval', 'agent_approval'],
  [
    'was split: agent proposal while its turn still runs',
    parkedForAgent,
    working,
    'status_awaiting_approval',
    'agent_approval',
  ],
  [
    'was split: agent proposal after a failed turn',
    parkedForAgent,
    failed,
    'status_awaiting_approval',
    'agent_approval',
  ],
  [
    'was split: agent proposal at a paired Stage',
    { ...parkedForAgent, stage_ownership: 'paired' },
    quiet,
    'status_awaiting_approval',
    'agent_approval',
  ],
  [
    'blocked outranks a live turn',
    { ...live, ticket_status: 'blocked', blocked: true },
    working,
    'blocked',
    'blocked',
  ],
  ['errored claim', { ...live, ticket_status: 'errored' }, null, 'errored', 'errored'],
  ['failed last turn', { ...live, ticket_status: 'empty' }, failed, 'errored', 'errored'],
  [
    'a live turn outranks a failed one',
    { ...live, ticket_status: 'agent_owned' },
    { ...working, last_turn_failed: true },
    'agent',
    'working',
  ],
  [
    'step out with an idle turn',
    { ...live, ticket_status: 'agent_owned' },
    quiet,
    'agent',
    'working',
  ],
  [
    'Worker setting up',
    { ...live, ticket_status: 'agent_owned', worker_setup: { step: 'clone' } },
    null,
    'agent',
    'working',
  ],
  [
    'ready for its next step belongs to its Worker, not Empty',
    { ...live, ticket_status: 'empty' },
    null,
    'agent',
    'working',
  ],
  [
    // The stage and status decide the group: a Worker in a turn does not make it agent work.
    'a Stage with no field to fill stays Empty, even while its Worker works',
    { ...live, ticket_status: 'empty', gating_field: null },
    working,
    'empty',
    'ready',
  ],
])('%s', (_name, value, attention, group, needs) => {
  const decided = ticket_presentation(value, attention);
  expect([decided.group, decided.needs]).toEqual([group, needs]);
});

test("a paired Stage is the owner's unless an agent holds its proposal, as its group says", () => {
  const userStage = { ...live, stage_ownership: 'paired', ticket_status: 'empty' };
  expect(ticket_presentation(userStage, null)).toMatchObject({ group: 'assigned', assigned: true });
  expect(ticket_presentation({ ...parkedForAgent, stage_ownership: 'paired' }, null)).toMatchObject(
    {
      group: 'status_awaiting_approval',
      assigned: false,
    },
  );
});

test('the approval flags name who holds a parked proposal, and only while it waits', () => {
  const pick = (value: object) => {
    const { awaiting_approval, awaiting_agent_approval } = ticket_presentation(value, null);
    return [awaiting_approval, awaiting_agent_approval];
  };
  expect(pick({ ...live, ticket_status: 'awaiting_approval' })).toEqual([true, false]);
  expect(pick(parkedForAgent)).toEqual([false, true]);
  expect(pick({ ...live, ticket_status: 'awaiting_approval', is_backlogged: true })).toEqual([
    false,
    false,
  ]);
  expect(
    pick({ integrity_error: {}, ticket_status: 'awaiting_approval', ceiling_holder: owner }),
  ).toEqual([false, false]);
});

// Distinct risk: Review message and ask liveness must use the workflow's terminal flag (not a
// hardcoded "done" string) and must drop child Tickets of a settled Manager.
test('messageOwnerIsLive rejects custom terminal stages, backlogged Tickets, settled Managers, and children of settled Managers', () => {
  expect(messageOwnerIsLive('ticket', { ...live }, false)).toBe(true);
  expect(messageOwnerIsLive('ticket', { ...live }, true)).toBe(false);
  expect(messageOwnerIsLive('ticket', { ...live, stage: 'archived', terminal: true }, false)).toBe(
    false,
  );
  expect(messageOwnerIsLive('ticket', { ...live, is_backlogged: true }, false)).toBe(false);
  expect(messageOwnerIsLive('ticket', { integrity_error: { reason: 'broken' } }, false)).toBe(
    false,
  );
  expect(messageOwnerIsLive('manager', { settled: false })).toBe(true);
  expect(messageOwnerIsLive('manager', { settled: true })).toBe(false);
  expect(messageOwnerIsLive('chief', {})).toBe(true);
});
