// Ports the 10 existing Python holder cases. Transaction snapshots preserve rollback
// checks. SQL wrappers replace Python-only authorizer and monkeypatch facilities.
import { expect, test, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { OWNER, CHIEF, type Principal } from '../core/contracts.ts';
import { admitCommand } from '../core/authority/intake.ts';
import * as authority from '../core/authority/service.ts';
import * as data from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { eligibleForOwnerReview } from '../navigation/views/logic.ts';
import { gating_field } from '../tickets/logic/rules/stages.ts';
import type { Ticket } from '../tickets/contracts.ts';
import type { Database, TransactionSql } from '../core/database/index.ts';
import {
  fixture,
  create,
  edit,
  propose,
  accept,
  read,
  row,
  dump,
  manager,
  now,
  worker,
} from './ticket_fixture.ts';
afterEach(() => vi.restoreAllMocks());
/**
 * Approve at the writer, below the decide command. The decide command refuses a Ticket holder
 * earlier, by shape, and keeps a receipt. These cases prove the writer's own rule.
 */
function accept_at_writer(db: Database, t: Ticket, next_holder: Principal, time: number): Ticket {
  return db.write((tx) =>
    data.accept_proposal(tx, t.id, {
      field: 'what_changes',
      principal: OWNER,
      now: time,
      next_ceiling: 'needs_implementation',
      next_holder,
      proposal_id: data.read_ticket(tx, t.id).proposal_id,
      decision_id: `test:${t.id}:writer-approve`,
    }),
  );
}
function park(db: Database, holder: Principal, time = 10): Ticket {
  return propose(
    db,
    create(db, {
      principal: holder,
      title: `Proposal for ${holder.kind}`,
      brief: 'Agreed kickoff',
      stated_ceiling: 'needs_what_changes',
      settle_kickoff: false,
      now: time,
    }),
    'Success proposal',
    time + 1,
  );
}
function under(db: Database, id: string): Ticket {
  return propose(
    db,
    create(db, {
      now: 10,
      title: 'Addressed to its Manager',
      stated_ceiling: 'needs_what_changes',
      settle_kickoff: false,
      manager_id: id,
      stated_holder: { kind: 'manager', id },
    }),
    'Success proposal',
    11,
  );
}
// Review admits a proposal by the navigation rule. These cases feed it the stored Ticket facts.
function review(db: Database): string[] {
  return db.read((sql) =>
    sql
      .all<{ id: string }>('SELECT id FROM tickets ORDER BY id')
      .map((row) => data.read_ticket(sql, row.id))
      .filter((t) =>
        eligibleForOwnerReview({
          ticket_status: t.ticket_status,
          is_backlogged: t.is_backlogged,
          ceiling_holder: { kind: t.ceiling_holder.kind, id: t.ceiling_holder.id },
          gating_field: gating_field(t.workflow, t.stage),
          proposal_field: t.pending_proposal?.field ?? null,
          proposal_created_at: t.pending_proposal?.created_at ?? null,
        }),
      )
      .map((t) => t.id),
  );
}
function guidanceDigest(db: Database, id: string): string {
  return db.read((sql) =>
    createHash('sha256')
      .update(
        sql.get<{ guidance: Buffer }>(
          'SELECT CAST(guidance AS BLOB) guidance FROM tickets WHERE id=?',
          [id],
        )!.guidance,
      )
      .digest('hex'),
  );
}
test('ticket_cannot_hold_or_decide_its_own_ceiling', () => {
  const db = fixture(),
    t = park(db, OWNER),
    self = worker(t.id);
  expect(() => accept_at_writer(db, t, self, now)).toThrow(
    "ceiling holder must be the user or the Ticket's direct manager",
  );
  expect(() =>
    db.read((sql) =>
      admitCommand(
        sql,
        self,
        'POST',
        '/api/tickets/{ticket_id}/accept/{field}',
        { ticket_id: t.id, field: 'what_changes' },
        {},
      ),
    ),
  ).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
});
test('review_lists_only_owner_addressed_proposals', () => {
  const db = fixture(),
    t = park(db, OWNER, 10);
  park(db, CHIEF, 20);
  expect(review(db)).toEqual([t.id]);
});
test('rejection_rolls_back_feedback_proposal_and_attempt_together', () => {
  const db = fixture(),
    t = park(db, OWNER);
  db.write((tx) =>
    tx.run("UPDATE tickets SET conversation_id='c_atomic_rejection' WHERE id=?", [t.id]),
  );
  // The attention observer fails inside the decision's transaction, so nothing of it stays.
  expect(() =>
    db.write((tx) => {
      tx.run('ALTER TABLE notification_attention_state RENAME TO attention_state_unavailable');
      apply(
        tx,
        'decide',
        t.id,
        'test-send-back',
        {
          decision: 'send_back',
          field: 'what_changes',
          proposal_id: t.proposal_id,
          message: 'Keep all rejection writes atomic.',
        },
        OWNER,
        20,
      );
    }),
  ).toThrow('no such table: notification_attention_state');
  const unchanged = read(db, t.id);
  expect(unchanged.pending_proposal).toEqual(t.pending_proposal);
  expect(unchanged.step_attempt).toBeNull();
  expect(
    db.read((sql) =>
      sql.get("SELECT 1 FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]'", [
        t.id,
      ]),
    ),
  ).toBeUndefined();
});
test('the_holder_moves_while_a_proposal_is_parked', () => {
  const db = fixture(),
    t = park(db, CHIEF);
  expect(t.pending_proposal).not.toBeNull();
  const handed = edit(db, t, { ceiling_holder: OWNER }, CHIEF, 12);
  expect(handed.ceiling_holder).toEqual(OWNER);
  expect(handed.ceiling).toBe(t.ceiling);
  expect(handed.proposal_id).toBe(t.proposal_id + 1);
  expect(handed.pending_proposal).toEqual(t.pending_proposal);
});
test('a_move_puts_a_stranded_proposal_back_in_the_user_review', () => {
  for (const previous of ['manager', 'chief']) {
    const db = fixture(),
      left = manager(db, 'Inbox triage'),
      joined = manager(db, 'Sprint hygiene'),
      t = previous === 'manager' ? under(db, left) : park(db, CHIEF);
    expect(review(db)).toEqual([]);
    db.write((tx) =>
      tx.run('UPDATE tickets SET guidance=? WHERE id=?', ['Historical move text λ', t.id]),
    );
    const before = guidanceDigest(db, t.id);
    db.write((tx) => {
      const guard = (current: TransactionSql): TransactionSql => ({
        savepoint: (work) => current.savepoint((nested) => work(guard(nested))),
        get: (sql, p) => {
          if (/\bguidance\b/i.test(sql)) throw new Error('guidance access denied');
          return current.get(sql, p);
        },
        all: (sql, p) => {
          if (/\bguidance\b/i.test(sql)) throw new Error('guidance access denied');
          return current.all(sql, p);
        },
        run: (sql, p) => {
          if (/\bguidance\b/i.test(sql)) throw new Error('guidance access denied');
          return current.run(sql, p);
        },
      });
      apply(guard(tx), 'edit', t.id, {
        edit: { manager_id: joined },
        title_max_chars: 200,
        principal: OWNER,
        now: 30,
      });
    });
    const moved = read(db, t.id);
    expect(moved.ceiling_holder).toEqual(OWNER);
    expect(moved.pending_proposal).toEqual(t.pending_proposal);
    expect(moved.proposal_id).toBe(t.proposal_id + 1);
    expect(moved.updated_at).toBe(30);
    expect(moved.ceiling).toBe(t.ceiling);
    expect(
      db.read((sql) =>
        sql.get<{ active: number }>(
          "SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type='awaiting_approval'",
          [t.id],
        ),
      )?.active,
    ).toBe(1);
    expect(review(db)).toEqual([t.id]);
    expect(guidanceDigest(db, t.id)).toBe(before);
    // The owner keeps the review on the return trip.
    expect(edit(db, moved, { manager_id: t.manager_id }).proposal_id).toBe(moved.proposal_id);
  }
});
test('a_backlogged_ticket_is_excluded_from_the_review_queue', () => {
  const db = fixture(),
    visible = park(db, OWNER, 10),
    backlogged = park(db, OWNER, 20);
  db.write((tx) =>
    data.set_ticket_backlog(tx, backlogged.id, { is_backlogged: true, principal: OWNER, now: 21 }),
  );
  expect(review(db)).toContain(visible.id);
  expect(review(db)).not.toContain(backlogged.id);
});
test('invalid_holder_edits_refuse_before_or_after_a_manager_move', () => {
  const db = fixture(),
    left = manager(db, 'Old Manager'),
    joined = manager(db, 'New Manager'),
    t = under(db, left),
    before = dump(db);
  for (const e of [
    { ceiling_holder: { kind: 'manager' as const, id: joined } },
    { manager_id: joined, ceiling_holder: t.ceiling_holder },
  ]) {
    expect(() => edit(db, t, e, OWNER, 30)).toThrow('must be the user or');
    expect(dump(db)).toEqual(before);
  }
});
test('historical_invalid_holders_remain_editable_and_repairable', () => {
  for (const repair of ['edit', 'accept']) {
    const db = fixture(),
      t = park(db, OWNER),
      stranger: Principal = { kind: 'manager', id: manager(db, 'Unrelated Manager') };
    db.write((tx) =>
      tx.run('UPDATE tickets SET ceiling_holder=? WHERE id=?', [JSON.stringify(stranger), t.id]),
    );
    const historical = read(db, t.id);
    expect(historical.ceiling_holder).toEqual(stranger);
    const edited = edit(db, t, { recap: 'Unrelated authorized update' }, OWNER, 20);
    expect(edited.recap).toBe('Unrelated authorized update');
    expect(edited.ceiling_holder).toEqual(stranger);
    expect(edit(db, t, { manager_id: historical.manager_id }, OWNER, 21).ceiling_holder).toEqual(
      stranger,
    );
    const before = dump(db);
    expect(() => edit(db, t, { ceiling_holder: stranger }, OWNER, 22)).toThrow(
      'must be the user or',
    );
    expect(dump(db)).toEqual(before);
    const repaired =
      repair === 'edit'
        ? edit(db, t, { ceiling_holder: OWNER }, OWNER, 23)
        : accept(db, t, 'what_changes', 'needs_implementation', OWNER, 23);
    if (repair === 'edit') expect(repaired.pending_proposal).toEqual(t.pending_proposal);
    else {
      expect(repaired.field_values.what_changes).toBe('Success proposal');
      expect(repaired.pending_proposal).toBeNull();
    }
    expect(repaired.ceiling_holder).toEqual(OWNER);
  }
});
test('a Worker cannot decide another Ticket or hold a review', () => {
  const db = fixture(),
    reviewer = park(db, OWNER),
    holder = worker(reviewer.id),
    target = park(db, OWNER, 20);
  expect(db.read((sql) => authority.isAbove(sql, holder, { kind: 'ticket', id: target.id }))).toBe(
    false,
  );
  const before = dump(db);
  for (const operation of ['create', 'edit', 'accept']) {
    expect(() => {
      if (operation === 'create')
        create(db, {
          title: 'Declared reviewer',
          brief: 'Kickoff',
          stated_ceiling: 'needs_what_changes',
          stated_holder: holder,
          settle_kickoff: false,
        });
      else if (operation === 'edit') edit(db, target, { ceiling_holder: holder }, OWNER, 30);
      else accept_at_writer(db, target, holder, 30);
    }).toThrow('must be the user or');
    expect(dump(db)).toEqual(before);
  }
});
test('creation checks the default holder and limits Worker handoffs to the current supervisor or Chief', () => {
  const db = fixture(),
    id = manager(db, 'Direct Manager'),
    m: Principal = { kind: 'manager', id },
    w = park(db, OWNER),
    before = dump(db);
  for (const [creator, assignment] of [
    [CHIEF, id],
    [m, null],
    [worker(w.id), null],
  ] as const) {
    expect(() =>
      create(db, {
        title: 'Invalid implicit holder',
        brief: 'Kickoff',
        principal: creator,
        stated_ceiling: 'needs_what_changes',
        manager_id: assignment,
        now: 30,
        settle_kickoff: false,
      }),
    ).toThrow('Set ceiling_holder');
    expect(dump(db)).toEqual(before);
  }
  const t = create(db, {
    title: 'Chief delegates to Manager',
    brief: 'Kickoff',
    principal: CHIEF,
    stated_ceiling: 'needs_what_changes',
    manager_id: id,
    stated_holder: m,
    now: 31,
    settle_kickoff: false,
  });
  expect(t.manager_id).toBe(id);
  expect(t.ceiling_holder).toEqual(m);

  // The holder alone cannot tell whether the creator works under this Manager.
  const handoff = { principal: worker(t.id), manager_id: id, settle_kickoff: false };
  for (const stated_holder of [m, OWNER]) {
    const child = create(db, { ...handoff, stated_holder, stated_ceiling: 'brief' });
    expect(child.ceiling_holder).toEqual(stated_holder);
    // No automatic step is due, but a message can also start a turn.
    const contact = () =>
      db.read((sql) => data.refuse_message_the_ticket_would_drop(sql, child.id, handoff.principal));
    expect(contact).toThrow('decision on the Brief');
    accept(db, child, 'brief');
    expect(contact).not.toThrow();
    expect(
      db.read((sql) => authority.isAbove(sql, handoff.principal, { kind: 'ticket', id: child.id })),
    ).toBe(false);
  }
  const other = manager(db, 'Other Manager');
  expect(() => create(db, { ...handoff, manager_id: other, stated_holder: OWNER })).toThrow(
    'own Manager',
  );
});
