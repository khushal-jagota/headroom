/**
 * Offer rules the behavior suite does not reach: a backlog pauses review notices but not error
 * alerts, automatic work limited to new Tickets offers nothing older, and a restart reopens a
 * notice that never reached delivery. The fixture writes Tickets without the door, so each case
 * derives its needs by hand, as `apply()` does after each write.
 */
import { expect, test } from 'vitest';
import { OWNER } from '../core/contracts.ts';
import * as tickets from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { apply } from '../tickets/core/apply.ts';
import {
  create,
  edit,
  fail_step,
  fixture,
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
  expect(current.message).toContain('You now hold the review of Test ticket.');
  expect(current.message).not.toContain('The user moved the review');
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

test('a notice taken by a stopped process opens again when it never reached delivery', () => {
  const db = fixture();
  db.write((tx) =>
    needs.write_source_failure_notice(tx, {
      source_id: 'source',
      episode: 1,
      responsibility_revision: 1,
      recipient: { kind: 'chief', id: 'chief' },
      summary: 'A source failed.',
      now,
    }),
  );
  db.write((tx) =>
    tx.run(
      "UPDATE needs SET state='in_flight',submission_id='notice_lost' WHERE kind='source_failure_notice'",
    ),
  );
  db.write((tx) => needs.release_unsent_submissions(tx, now));
  expect(db.read((sql) => sql.all('SELECT state,submission_id FROM needs'))).toEqual([
    { state: 'open', submission_id: null },
  ]);
});

/** A send back needs the Worker's conversation. */
function with_conversation<T extends { id: string }>(db: ReturnType<typeof fixture>, ticket: T): T {
  db.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['c_' + ticket.id, ticket.id]),
  );
  return ticket;
}
const send_back = (_id: string, proposal_id: number, operation_id: string, message: string) => ({
  operation_id,
  command: { decision: 'send_back', field: 'what_changes', proposal_id, message },
});

test('a note whose attempt closed before its opener went rides the next attempt', () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const first = propose(db, ticket, 'First.');
  const x = send_back(ticket.id, first.proposal_id, 'op-x', 'Note X.');
  db.write((tx) => apply(tx, 'decide', ticket.id, x.operation_id, x.command, OWNER, now));
  // The Worker files again before the opener that carries Note X goes out.
  const second = propose(db, read(db, ticket.id), 'Second.');
  const y = send_back(ticket.id, second.proposal_id, 'op-y', 'Note Y.');
  db.write((tx) => apply(tx, 'decide', ticket.id, y.operation_id, y.command, OWNER, now));
  const attempt_id = read(db, ticket.id).step_attempt!.attempt_id;
  // The kickoff approval never reached a Worker in this fixture either, so it rides along first.
  expect(
    db
      .read((sql) => step_attempts.decision_notes(sql, attempt_id))
      .map((note) => note.text)
      .slice(-2),
  ).toEqual([expect.stringContaining('Note X.'), expect.stringContaining('Note Y.')]);
});

test('a replayed send back stops no turn', () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const proposed = propose(db, ticket, 'First.');
  const x = send_back(ticket.id, proposed.proposal_id, 'op-replayed', 'Note.');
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
  // The mover stopped the turn, then a client retried the same decision.
  db.write((tx) => tx.run("DELETE FROM needs WHERE state='stopping'"));
  decide();
  expect(stopping()).toEqual([]);
});
