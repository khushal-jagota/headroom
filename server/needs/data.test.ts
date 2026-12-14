/**
 * Offer rules the behavior suite does not reach: a backlog pauses review notices but not error
 * alerts, automatic work limited to new Tickets offers nothing older, and a restart reopens a
 * notice that never reached delivery. The fixture writes Tickets without the door, so each case
 * derives its needs by hand, as `apply()` does after each write.
 */
import { expect, test, vi } from 'vitest';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { AutomaticStartAdmission } from '../conversation/start_admission/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { manager_agent_key } from '../managers/data.ts';
import { message_content_text, text_message_content } from '../conversation/message_content.ts';
import { TestClock } from '../core/clock.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { Mover } from './mover.ts';
import { OWNER } from '../core/contracts.ts';
import * as tickets from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { apply } from '../tickets/core/apply.ts';
import {
  accept,
  create,
  edit,
  fail_step,
  fixture,
  fixture_path,
  manager,
  now,
  propose,
  read,
} from '../tests/ticket_fixture.ts';
import * as needs from './data.ts';

test('a backlog pauses a review notice, and a queued one is dropped until resume', () => {
  const db = fixture();
  const id = manager(db, 'Deferred work');
  const holder = { kind: 'manager' as const, id };
  const ticket = propose(
    db,
    edit(db, create(db, { manager_id: id }), { ceiling_holder: holder }),
    'Review later',
  );
  db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, now));
  const queued = db.write((tx) => needs.claim_notice_submission(tx, holder, { now }))!;
  expect(queued.message).toContain('filed a proposal');
  db.write((tx) =>
    tickets.set_ticket_backlog(tx, ticket.id, { is_backlogged: true, principal: OWNER, now }),
  );
  // The queued message leaves delivery's queue: it is dropped, and the notice waits.
  expect(db.write((tx) => needs.admit_notice_submission(tx, queued.submission_id, now + 1))).toBe(
    'ticket_backlogged',
  );
  expect(db.read((sql) => needs.notice_recipients(sql, { now: now + 2 }))).toEqual([]);
  // An error alert still reaches the Manager while the Ticket is backlogged.
  fail_step(db, ticket.id, 'actual failure', now + 3);
  db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, now + 3));
  const alert = db.write((tx) => needs.claim_notice_submission(tx, holder, { now: now + 4 }))!;
  expect(alert.message).toContain('actual failure');
  expect(alert.message).not.toContain('filed a proposal');
  db.write((tx) =>
    tickets.set_ticket_backlog(tx, ticket.id, { is_backlogged: false, principal: OWNER, now }),
  );
  expect(
    db.write((tx) => needs.claim_notice_submission(tx, holder, { now: now + 5 }))?.message,
  ).toContain('filed a proposal');
});

test('a queued review that returns to the same holder names the latest mover', () => {
  const db = fixture();
  const chief = { kind: 'chief', id: 'chief' } as const;
  const ticket = propose(db, create(db), 'Review this.');
  edit(db, ticket, { ceiling_holder: chief }, OWNER, now);
  const stale = db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))!;
  expect(stale.message).toContain('The user moved the review of Test ticket to you.');

  edit(db, ticket, { ceiling_holder: OWNER }, OWNER, now);
  edit(db, ticket, { ceiling_holder: chief }, chief, now);

  expect(db.write((tx) => needs.admit_notice_submission(tx, stale.submission_id, now))).toBe(
    'notice_occasion_ended',
  );
  const current = db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))!;
  // The owner's takeover still reaches the Chief, before the newer review in the same batch.
  expect(current.message).toContain(
    `The user took over the What Changes review of Ticket \`${ticket.id}\` (Test ticket). You no longer decide whether to approve this stage.\n- You now hold the review of Test ticket.`,
  );
  expect(current.message).not.toContain('The user moved the review');

  // The Chief returns it voluntarily. No former-holder notice goes back to the Chief.
  edit(db, ticket, { ceiling_holder: OWNER }, chief, now);
  expect(db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))).toBeNull();
});

test('automatic work for new Tickets only offers their notices', () => {
  const db = fixture();
  const copied = create(db, { now: 1, title: 'Copied' });
  const fresh = create(db, { now: 2, title: 'Trial' });
  for (const ticket of [copied, fresh]) {
    fail_step(db, ticket.id, 'stopped', 3);
    db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, 3));
  }
  db.write((tx) =>
    needs.write_source_failure_notice(tx, {
      source_id: 'source',
      episode: 1,
      responsibility_revision: 1,
      recipient: { kind: 'chief', id: 'chief' },
      summary: 'A source failed.',
      now: 3,
    }),
  );
  const options = { now: 3, automatic_tickets_created_after: 2 };
  const chief = { kind: 'chief' as const, id: 'chief' };
  expect(db.read((sql) => needs.notice_recipients(sql, options))).toEqual([chief]);
  const message = db.write((tx) => needs.claim_notice_submission(tx, chief, options))!.message;
  expect(message).toContain(fresh.id);
  expect(message).not.toContain(copied.id);
  expect(message).not.toContain('A source failed.');
});

test('the mover reopens unsent notices and reaches online Managers while offline notices wait', async () => {
  const db = fixture();
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const starts = new AutomaticStartAdmission({ clock: () => clock.nowUnix() });
  for (let i = 0; i <= starts.limit; i++) {
    const id = manager(db, `Manager ${i}`);
    db.write((tx) => {
      tx.run('INSERT INTO agents(agent_key,machine_id) VALUES (?,?)', [
        manager_agent_key(id),
        i < starts.limit ? ORIGINAL_MAC_MACHINE_ID : HOME_MACHINE_ID,
      ]);
      needs.write_delivery_failure_notice(tx, {
        submission_id: id,
        sender: { kind: 'manager', id },
        summary: i < starts.limit ? 'Offline' : 'Online',
        now: now - starts.limit + i,
      });
      // A stopped process took these notices but never handed them to delivery.
      expect(needs.claim_notice_submission(tx, { kind: 'manager', id }, { now })).not.toBeNull();
    });
  }
  const system = new InMemoryConversationSystem();
  const send = vi.spyOn(system, 'send');
  const loop = new Mover({
    database: db,
    clock,
    conversation_system: Object.assign(system, { start_admission: starts }),
    assert_database_owned() {},
    workspace_context: { db_path: fixture_path(db), workspace_root: null },
  });
  expect(db.read((sql) => sql.all('SELECT DISTINCT state,submission_id FROM needs'))).toEqual([
    { state: 'open', submission_id: null },
  ]);
  for (let pass = 0; pass < 2; pass++) {
    await loop.poll_once();
    await loop.drain();
  }
  expect(send.mock.calls.map(([, content]) => message_content_text(content))).toEqual([
    expect.stringContaining('Online'),
  ]);
  expect(db.read((sql) => needs.notice_recipients(sql, { now: now + 5 }))).toHaveLength(
    starts.limit,
  );
});

/** A send back needs the Worker's conversation. */
function with_conversation<T extends { id: string }>(db: ReturnType<typeof fixture>, ticket: T): T {
  db.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['c_' + ticket.id, ticket.id]),
  );
  return ticket;
}
const send_back = (proposal_id: number, operation_id: string, message: string | null) => ({
  operation_id,
  command: { decision: 'send_back', field: 'what_changes', proposal_id, message },
});

test('a stranded send-back reason does not follow a Ticket past its approved stage', () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const first = propose(db, ticket, 'First.');
  const reason = send_back(first.proposal_id, 'op-revision', 'Revise this stage.');
  db.write((tx) => {
    apply(tx, 'decide', ticket.id, reason.operation_id, reason.command, OWNER, now);
    // The old server let a replacement park while that reason was still waiting.
    tx.run('UPDATE tickets SET pending_proposal=?,proposal_id=proposal_id+1 WHERE id=?', [
      JSON.stringify(first.pending_proposal),
      ticket.id,
    ]);
    step_attempts.close_open_attempt(tx, ticket.id, now);
  });
  const parked = read(db, ticket.id);
  expect(db.read((sql) => step_attempts.current_send_back(sql, parked))?.delivery).toBe('waiting');
  const next = accept(db, parked, 'what_changes', 'needs_implementation');
  expect(db.read((sql) => step_attempts.current_send_back(sql, next))).toBeNull();
  expect(
    db
      .read((sql) => step_attempts.decision_notes(sql, next.step_attempt!.attempt_id))
      .map((note) => note.operation_id),
  ).not.toContain(reason.operation_id);
});

test('a send-back without guidance stops the turn once across retries', async () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const proposed = propose(db, ticket, 'First.');
  const x = send_back(proposed.proposal_id, 'op-replayed', null);
  const decide = () =>
    db.write((tx) => apply(tx, 'decide', ticket.id, x.operation_id, x.command, OWNER, now));
  const stopping = () =>
    db.read((sql) =>
      sql.all<{ turn_stop_origin: string }>(
        "SELECT turn_stop_origin FROM needs WHERE state='stopping'",
      ),
    );
  decide();
  expect(stopping().map((row) => JSON.parse(row.turn_stop_origin))).toEqual([
    { reason: 'ticket_sent_back', principal: OWNER, subsystem: 'worker_mover' },
  ]);
  const system = new InMemoryConversationSystem();
  const conversation_id = 'c_' + ticket.id;
  await system.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      model: 'fixture',
      workspace_folder: '/workspace',
    }),
  );
  await system.send(conversation_id, text_message_content('Active turn'), {
    sender_label: 'Owner',
  });
  const interrupt = vi.spyOn(system, 'interrupt');
  const loop = new Mover({
    database: db,
    clock: new TestClock('2026-07-04T10:00:00+00:00'),
    conversation_system: system,
    assert_database_owned() {},
    workspace_context: {
      db_path: fixture_path(db),
      workspace_root: null,
      automatic_tickets_created_after: now + 1,
    },
    steps: {
      connect_database: () => db,
      conversation_system: system,
      worker_type_registry: configured_worker_type_registry(),
      now: () => now,
    },
  });
  try {
    await loop.poll_once();
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(conversation_id, {
      reason: 'ticket_sent_back',
      principal: OWNER,
      subsystem: 'worker_mover',
    });
    decide();
    await loop.poll_once();
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(stopping()).toEqual([]);
  } finally {
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});
