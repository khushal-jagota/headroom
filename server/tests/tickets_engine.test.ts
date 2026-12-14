// Ports the 12 existing Python rule tests. Real SQLite through the shared write door
// protects stage/attempt ordering and atomic row updates that pure decision tests omit.
import { seed_machine_lease } from '../machines/fixture.ts';
import { expect, test, vi, afterEach } from 'vitest';
import type { FastifyRequest } from 'fastify';
import {
  compose_worker_step_prompt,
  mid_step_memory_loss_prompt,
} from '../runtime/logic/worker_step_prompt.ts';
import { TicketWorkspaceResources } from '../tickets/resource_versions.ts';
import { OWNER } from '../core/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { register_machine } from '../machines/executor_credentials.ts';
import { worker_resolve } from '../runtime/conversation_start.ts';
import { admitCommand } from '../core/authority/intake.ts';
import * as data from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { record_ticket_integrity } from '../tickets/core/integrity.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import * as blocks from '../tickets/data/blocks.ts';
import {
  fixture,
  create,
  edit,
  propose,
  accept,
  advance,
  read,
  row,
  start_step,
  now,
  worker,
} from './ticket_fixture.ts';
afterEach(() => vi.restoreAllMocks());
// Risk: create or rename accepts a long title, or an older title blocks unrelated edits.
// The shared SQLite writer tests did not cover the title word limit or legacy titles.
test('Ticket titles allow at most six space-separated words without blocking legacy edits', () => {
  const db = fixture();
  const six = 'One  two three four five six';
  const seven = 'One two three four five six seven';
  const error = 'A Ticket title must have at most 6 words.';
  expect(() => create(db, { title: seven })).toThrow(error);
  let ticket = create(db, { title: six });
  expect(() => edit(db, ticket, { title: seven })).toThrow(error);
  db.write((tx) => tx.run('UPDATE tickets SET title=? WHERE id=?', [seven, ticket.id]));
  ticket = read(db, ticket.id);
  ticket = edit(db, ticket, { recap: 'A new recap.' });
  expect(ticket.title).toBe(seven);
  expect(edit(db, ticket, { title: seven, recap: 'Another recap.' }).title).toBe(seven);
  expect(edit(db, ticket, { title: six }).title).toBe(six);
});
// Risk: the saved choice or the target instruction can be lost when a Worker step starts.
test('starting branch survives edits and reaches the Worker step', () => {
  const db = fixture();
  let ticket = create(db, { starting_branch: 'feature/shared' });
  expect(read(db, ticket.id).starting_branch).toBe('feature/shared');
  expect(
    compose_worker_step_prompt(ticket, { worker_type_definition: ticket.workflow }).model_text,
  ).toContain('Target it for the pull request');
  expect(() => edit(db, ticket, { starting_branch: '-bad' })).toThrow();
  ticket = edit(db, ticket, { starting_branch: null });
  expect(read(db, ticket.id).starting_branch).toBeNull();
});
// A stage can start after an edit at the top of a long Brief. The branch and legacy
// cases omit this risk. Reuse their SQLite fixture and check the outgoing prompt.
test('Implementation receives the full edited Brief, with a full-read fallback for large fields', () => {
  const db = fixture();
  const ticket = advance(db, create(db), 'needs_implementation');
  const prompt = (brief: string) => {
    const current = edit(db, read(db, ticket.id), {
      field_values: { brief },
      replaced_field_values: { brief: read(db, ticket.id).field_values.brief },
    });
    return compose_worker_step_prompt(current, { worker_type_definition: current.workflow })
      .model_text;
  };
  const brief = 'New limit at the top.\n' + 'Keep this.\n'.repeat(500) + 'Original last line.';
  expect(prompt(brief)).toContain(brief);
  const large = prompt(brief.repeat(5));
  expect(large).toContain('panels ticket show brief');
  expect(large).not.toContain('Original last line.');
  expect(mid_step_memory_loss_prompt(ticket)).toContain('panels-worker-coding');
});
// An old Ticket must still load and direct its Worker to a field that exists.
test('a saved workflow without Brief stays readable but cannot start a new Ticket', () => {
  const db = fixture();
  const ticket = create(db, { brief: '', settle_kickoff: false });
  const workflow = {
    ...ticket.workflow,
    specialist_skill: null,
    fields: ticket.workflow.fields.slice(1),
    stages: ticket.workflow.stages.slice(1),
  };
  expect(() => create(db, { workflow, brief: '', settle_kickoff: false })).toThrow(/Brief.*first/);
  const initial = workflow.stages[0].id;
  db.write((tx) =>
    tx.run('UPDATE tickets SET workflow_json=?, stage=?, ceiling=? WHERE id=?', [
      JSON.stringify(workflow),
      initial,
      initial,
      ticket.id,
    ]),
  );
  const saved = read(db, ticket.id);
  expect(saved.workflow).toEqual(workflow);
  const opener = compose_worker_step_prompt(saved, { worker_type_definition: saved.workflow });
  expect(opener.model_text).toContain('Read your Ticket first: panels ticket show workflow');
  expect(mid_step_memory_loss_prompt(saved)).toContain(
    'Re-read your Ticket with panels ticket show workflow',
  );
});
// Risk: after an auto-accept, a proposal landed in the next Stage and a Ticket skipped its work.
test('a proposal for a Stage the Ticket has left is refused and files nothing', () => {
  const db = fixture();
  const t = create(db);
  const file = (expected_stage: string | null) =>
    db.write((tx) =>
      data.file_proposal_with_stage(tx, t.id, {
        body: 'Text',
        principal: worker(t.id),
        now,
        expected_stage,
      }),
    );
  expect(() => file('needs_consequences')).toThrow(/Ticket is at Stage .*not needs_consequences/);
  expect(read(db, t.id).pending_proposal).toBeNull();
  expect(file(t.stage).filed_stage).toBe(t.stage);
});

test('only an accepted Brief changes the title supplied with approval, even on replay', () => {
  const db = fixture();
  const original = create(db, { brief: 'proposed note', settle_kickoff: false });
  const t = edit(db, original, { title: 'Independent title' });
  expect(t.pending_proposal).toEqual(original.pending_proposal);
  expect(t.stage).toBe('needs_brief');
  const approve = (id: string, next_ceiling: string, kickoff_title = 'Approved title') =>
    db.write((tx) =>
      apply(
        tx,
        'decide',
        t.id,
        id,
        {
          decision: 'approve',
          field: 'brief',
          proposal_id: t.proposal_id,
          next_holder: OWNER,
          next_ceiling,
          kickoff_title,
        },
        OWNER,
        now,
      ),
    );
  expect(approve('bad-ceiling', 'unknown').receipt?.error?.code).toBe('scope_invalid');
  expect(approve('bad-title', 'none', 'x'.repeat(201)).receipt?.error?.code).toBe('title_too_long');
  expect(read(db, t.id)).toEqual(t);
  const result = approve('accepted', 'none');
  const approved = read(db, t.id);
  expect(approved).toMatchObject({
    stage: 'needs_what_changes',
    ticket_status: 'empty',
    title: 'Approved title',
    pending_proposal: null,
    field_values: { brief: 'proposed note' },
  });
  const renamed = edit(db, approved, { title: 'Later title' });
  expect(approve('accepted', 'none')).toEqual(result);
  expect(read(db, t.id)).toEqual(renamed);
  expect(() => approve('accepted', 'none', 'Different title')).toThrow('different content');
});
test('a07_closeout_routing', () => {
  const db = fixture();
  let t1 = edit(db, create(db), { ceiling: 'needs_consequences' });
  for (const body of ['a', 'i']) t1 = propose(db, t1, body);
  expect(t1.stage).toBe('needs_consequences');
  t1 = propose(db, t1, 'c');
  expect(t1.stage).toBe('needs_consequences');
  expect(t1.pending_proposal).not.toBeNull();
  expect(t1.field_values.consequences).toBeUndefined();
  t1 = accept(db, t1, 'consequences');
  expect(t1.stage).toBe('done');
  expect(t1.field_values.consequences).toBe('c');
  expect(t1.ceiling).toBe('done');
  expect(edit(db, create(db), { ceiling: 'done' }).ceiling).toBe('done');
  let t3 = edit(db, create(db), { ceiling: 'needs_implementation' });
  t3 = propose(db, t3, 'a');
  expect(t3.stage).toBe('needs_implementation');
  t3 = propose(db, t3, 'i');
  expect(t3.stage).toBe('needs_implementation');
  expect(t3.pending_proposal).not.toBeNull();
  t3 = accept(db, t3, 'implementation', 'done');
  expect(t3.stage).toBe('needs_consequences');
  expect(t3.ceiling).toBe('done');
  expect(
    compose_worker_step_prompt(t3, { worker_type_definition: t3.workflow }).model_text,
  ).toContain('The Consequences report settles below the ceiling.');
  t3 = propose(db, t3, 'c');
  expect(t3.stage).toBe('done');
  expect(t3.pending_proposal).toBeNull();
});
test('a36_onward_scope', () => {
  const db = fixture();
  let t = propose(db, create(db), 'body');
  expect(t.pending_proposal).not.toBeNull();
  const before = row(db, t.id);
  for (const [ceiling, code] of [
    [null, 'scope_missing'],
    ['needs_what_changes', 'scope_invalid'],
    ['needs_nothing', 'scope_invalid'],
  ] as const) {
    expect(() => accept(db, t, 'what_changes', ceiling)).toThrow(expect.objectContaining({ code }));
    expect(row(db, t.id)).toEqual(before);
  }
  expect(read(db, t.id)).toMatchObject({
    stage: 'needs_what_changes',
    ceiling: 'needs_what_changes',
    pending_proposal: { body: 'body' },
  });
  expect(read(db, t.id).field_values.what_changes).toBeUndefined();
  expect(() =>
    db.read((sql) =>
      admitCommand(
        sql,
        worker(t.id),
        'POST',
        '/api/tickets/{ticket_id}/accept/{field}',
        { ticket_id: t.id, field: 'what_changes' },
        {},
      ),
    ),
  ).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
  expect(row(db, t.id)).toEqual(before);
  t = accept(db, t, 'what_changes');
  expect(t.stage).toBe('needs_implementation');
  expect(t.ceiling).toBe('needs_implementation');
  t = propose(db, t, 'x');
  expect(t.stage).toBe('needs_implementation');
  expect(t.ticket_status).toBe('awaiting_approval');
  let t2 = propose(db, create(db), 'body');
  t2 = accept(db, t2, 'what_changes');
  t2 = propose(db, t2, 'draft');
  expect(t2.pending_proposal).not.toBeNull();
  expect(t2.stage).toBe('needs_implementation');
  let t3 = propose(db, create(db), 'body');
  t3 = accept(db, t3, 'what_changes', 'needs_consequences');
  expect(t3.ceiling).toBe('needs_consequences');
  t3 = propose(db, t3, 'a');
  expect(t3).toMatchObject({
    stage: 'needs_consequences',
    ceiling: 'needs_consequences',
    field_values: { implementation: 'a' },
    pending_proposal: null,
  });
  let early = propose(db, create(db), 'scope');
  early = accept(db, early, 'what_changes', 'done');
  expect(early.ceiling).toBe('done');
  early = propose(db, early, 'implementation');
  early = propose(db, early, 'consequences');
  expect(early).toMatchObject({ stage: 'done', pending_proposal: null });
  const t4 = advance(db, create(db));
  expect(t4.stage).toBe('done');
  expect(t4.ceiling).toBe('done');
});
test('every_creation_blocker_holds_until_the_last_one_is_done', () => {
  const db = fixture(),
    blockers = Array.from({ length: 4 }, (_, i) => create(db, { title: `Blocker ${i}` })),
    t = create(db, {
      title: 'Blocked four times',
      settle_kickoff: false,
      stated_ceiling: 'needs_what_changes',
      blocked_by_ticket_ids: blockers.map((b) => b.id),
    });
  expect(t.ticket_status).toBe('blocked');
  expect(
    blockers.map((b) =>
      db.read((sql) =>
        sql
          .all<{ blocked_ticket_id: string }>(
            'SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? ORDER BY blocked_ticket_id',
            [b.id],
          )
          .map((r) => r.blocked_ticket_id),
      ),
    ),
  ).toEqual(blockers.map(() => [t.id]));
  expect(start_step(db, t.id)).toBeNull();
  for (const index of [2, 0, 3]) {
    advance(db, blockers[index]!);
    expect(read(db, t.id).ticket_status).toBe('blocked');
    expect(start_step(db, t.id)).toBeNull();
  }
  advance(db, blockers[1]!);
  expect(start_step(db, t.id, now + 1)?.ticket_status).toBe('agent_owned');
});
test('a_creation_blocker_outranks_a_parked_brief', () => {
  const db = fixture(),
    blocker = create(db),
    t = create(db, {
      title: 'Parked and blocked',
      settle_kickoff: false,
      blocked_by_ticket_ids: [blocker.id],
    });
  expect(t.stage).toBe('needs_brief');
  expect(t.pending_proposal).not.toBeNull();
  expect(t.ticket_status).toBe('blocked');
  expect(accept(db, t, 'brief', 'needs_what_changes').ticket_status).toBe('blocked');
  expect(start_step(db, t.id)).toBeNull();
});
test('a_failed_creation_block_rolls_the_whole_create_back', () => {
  const db = fixture(),
    first = create(db),
    second = create(db),
    count = db.read((sql) => sql.get<{ n: number }>('SELECT COUNT(*) n FROM tickets')!.n),
    write = blocks.add_ticket_block,
    written: string[] = [];
  vi.spyOn(blocks, 'add_ticket_block').mockImplementation((tx, blocking, blocked, time) => {
    written.push(blocking);
    if (written.length === 2) throw new Error('block write failed mid-create');
    write(tx, blocking, blocked, time);
  });
  expect(() =>
    create(db, {
      title: 'Never existed',
      settle_kickoff: false,
      stated_ceiling: 'needs_what_changes',
      blocked_by_ticket_ids: [first.id, second.id],
    }),
  ).toThrow('mid-create');
  expect(written).toEqual([first.id, second.id]);
  expect(db.read((sql) => sql.get<{ n: number }>('SELECT COUNT(*) n FROM tickets')!.n)).toBe(count);
  expect(
    db.read((sql) =>
      sql.all('SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=?', [first.id]),
    ),
  ).toEqual([]);
});
test('an_unsent_opener_does_not_end_a_newer_attempt', () => {
  const db = fixture(),
    t = create(db),
    claimed = start_step(db, t.id)!;
  expect(claimed).not.toBeNull();
  const not_sent = (time: number) =>
    db.write((tx) => step_attempts.opener_not_sent(tx, claimed.step_attempt!.attempt_id, time));
  not_sent(now);
  expect(read(db, t.id).step_attempt?.state).toBe('queued');
  const reclaimed = start_step(db, t.id, now + 5)!;
  expect(reclaimed.ticket_status).toBe(claimed.ticket_status);
  expect(reclaimed.step_attempt!.attempt_id).not.toBe(claimed.step_attempt!.attempt_id);
  not_sent(now + 6);
  expect(read(db, t.id).step_attempt).toEqual(reclaimed.step_attempt);
  expect(read(db, t.id).ticket_status).toBe('agent_owned');
});
// Gap: the settled-field edit guard. An edit must name the text it replaces, and a stale text
// is refused with nothing written.
test('auto_approval_old_data_and_multi_field_edit', () => {
  const db = fixture();
  let t = create(db, { stated_ceiling: 'needs_implementation', settle_kickoff: false });
  expect(t.field_approvals.brief!.method).toBe('auto_accept');
  t = propose(db, t, 'Changes');
  expect(t.field_approvals.what_changes).toMatchObject({
    principal: null,
    display_label: 'Auto-accepted',
  });
  const before = row(db, t.id);
  expect(() =>
    edit(db, t, { field_values: { brief: 'Changed', implementation: 'Not settled' } }),
  ).toThrow();
  expect(row(db, t.id)).toEqual(before);
  expect(() => edit(db, t, { field_values: { brief: 'Changed' } })).toThrow(
    'a field edit must send the text it replaces',
  );
  expect(() =>
    edit(db, t, {
      field_values: { brief: 'Changed' },
      replaced_field_values: { brief: 'Not what was read' },
    }),
  ).toThrow('the field changed since you read it');
  expect(row(db, t.id)).toEqual(before);
  const brief = t.field_values.brief!;
  t = edit(db, t, {
    field_values: { brief: 'Changed', what_changes: 'Changes' },
    replaced_field_values: { brief, what_changes: 'Changes' },
  });
  expect(t.field_approvals.brief!.method).toBe('unknown');
  expect(t.field_approvals.what_changes!.method).toBe('auto_accept');
  t = edit(db, t, {
    field_values: { what_changes: 'Changed', brief: 'Changed' },
    replaced_field_values: { what_changes: 'Changes', brief: 'Changed' },
  });
  expect(Object.values(t.field_approvals).every((a) => a.method === 'unknown')).toBe(true);
  db.write((tx) => tx.run("UPDATE tickets SET field_approvals='{}' WHERE id=?", [t.id]));
  const old = read(db, t.id);
  expect(Object.keys(old.field_approvals).sort()).toEqual(Object.keys(old.field_values).sort());
  expect(
    Object.values(old.field_approvals).every(
      (a) => a.display_label === 'Approval unknown' && a.principal === null,
    ),
  ).toBe(true);
});

// Gap: original-Mac comparisons cannot prove that runtime overrides use another
// destination's complete catalogue. Reuse the ordinary Ticket database without a host.
test('worker model overrides use the named destination rather than the legacy Mac catalogue', () => {
  const db = fixture();
  const grant = db.write((tx) => register_machine(tx, 'Build host', 'linux'));
  db.write((tx) => seed_machine_lease(tx, grant.machine_id));
  const ticket = create(db, {
    machine_id: grant.machine_id,
    employee_launch_model: 'remote-model',
  });
  db.write((tx) => {
    for (const [machine_id, model_id] of [
      [ORIGINAL_MAC_MACHINE_ID, 'original-model'],
      [grant.machine_id, 'remote-model'],
    ])
      tx.run(
        'INSERT INTO machine_backend_snapshots (machine_id,backend_key,snapshot_json) VALUES (?,?,?)',
        [
          machine_id,
          'codex',
          JSON.stringify({ models_complete: true, available_models: [{ model_id }] }),
        ],
      );
  });
  const options = { workspace_folder: '/synthetic' };
  expect(() =>
    worker_resolve(
      db,
      ticket,
      { ...data.ticket_run_choice(ticket), model: 'original-model' },
      options,
    ),
  ).toThrow('not offered by codex on Build host');
  expect(
    worker_resolve(
      db,
      ticket,
      { ...data.ticket_run_choice(ticket), model: 'remote-model' },
      options,
    ),
  ).toMatchObject({
    model: 'remote-model',
  });
});

// Gap: simple stage tests omit final holder preservation, raw receipt replay after
// advancement, and the actual recovery instructions delivered into existing turns.
test('Consequences remains a reviewed report and preserves final approval replay', () => {
  const db = fixture();
  let ticket = edit(db, advance(db, create(db), 'needs_implementation'), {
    ceiling: 'needs_implementation',
  });
  ticket = propose(db, ticket, 'Implemented');
  // Approvals go through decide. A replayed operation answers with its saved receipt.
  const decide = (operation_id: string, command: Record<string, unknown>) =>
    db.write((tx) =>
      apply(tx, 'decide', ticket.id, operation_id, { decision: 'approve', ...command }, OWNER, now),
    );
  const scope = {
    field: 'implementation',
    proposal_id: ticket.proposal_id,
    next_ceiling: 'needs_consequences',
  };
  const scoped = decide('final-scope-replay', scope);
  ticket = read(db, ticket.id);
  expect(ticket).toMatchObject({
    stage: 'needs_consequences',
    ceiling: 'needs_consequences',
    ceiling_holder: OWNER,
  });
  expect(decide('final-scope-replay', scope)).toEqual(scoped);
  expect(read(db, ticket.id).stage).toBe('needs_consequences');
  const prompt = compose_worker_step_prompt(ticket, { worker_type_definition: ticket.workflow });
  expect(prompt.model_text).toContain('The ceiling holder reviews the Consequences report.');
  expect(prompt.model_text).toContain('Do not repeat completed side effects.');
  expect(prompt.inputs[1]).toEqual({
    name: 'Consequences work and recovery',
    quoted: true,
    text: ticket.workflow.stages.find((s) => s.id === ticket.stage)!.instructions,
  });
  ticket = propose(db, ticket, 'Verified consequences');
  const final = { field: 'consequences', proposal_id: ticket.proposal_id };
  const finished = decide('final-report-replay', final);
  ticket = read(db, ticket.id);
  expect(ticket).toMatchObject({
    stage: 'done',
    ceiling: 'done',
    ceiling_holder: OWNER,
    field_values: { consequences: 'Verified consequences' },
  });
  expect(decide('final-report-replay', final)).toEqual(finished);
  expect(read(db, ticket.id)).toEqual(ticket);
  const historical = {
    ...ticket.workflow,
    specialist_skill: null,
    stages: ticket.workflow.stages.map((stage) =>
      stage.gating_field === 'consequences' ? { ...stage, ownership_mode: 'user' as const } : stage,
    ),
  };
  expect(() => create(db, { worker_type: null, workflow: historical })).toThrow(
    'Consequences must be the final worker-owned stage before Done',
  );
  db.write((tx) =>
    tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [
      JSON.stringify(historical),
      ticket.id,
    ]),
  );
  expect(read(db, ticket.id).workflow).toEqual(historical);
});

// Gap: an opener's outcome can arrive after a newer attempt started, and an uncertain note
// must produce a matching workspace body and version without a Ticket edit.
test('a late opener outcome changes only its own attempt and versions unresolved feedback', () => {
  const db = fixture();
  const ticket = create(db);
  const first = start_step(db, ticket.id)!;
  db.write((tx) => step_attempts.opener_not_sent(tx, first.step_attempt!.attempt_id, now));
  const newer = start_step(db, ticket.id)!;
  db.write((tx) =>
    step_attempts.settle_opener(tx, first.step_attempt!.attempt_id, { kind: 'uncertain' }, now),
  );
  expect(read(db, ticket.id).step_attempt).toEqual(newer.step_attempt);
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
  const resources = new TicketWorkspaceResources();
  const capture = () =>
    db.read((sql) => {
      const snapshot = resources.capture(
        sql,
        {} as FastifyRequest,
        `/api/tickets/${ticket.id}/workspace`,
      )!;
      return {
        revision: snapshot.revision,
        body: snapshot.read() as { unresolved_decision_feedback: unknown[] },
      };
    });
  const before = capture();
  // The note travelled in the newer opener, whose outcome the ledger holds as uncertain, and the
  // attempt errored.
  const opener = db.read(
    (sql) =>
      sql.get<{ opener_message_id: string }>(
        'SELECT opener_message_id FROM ticket_step_attempts WHERE attempt_id=?',
        [newer.step_attempt!.attempt_id],
      )!.opener_message_id,
  );
  db.write((tx) => {
    step_attempts.opener_dispatched(tx, newer.step_attempt!.attempt_id, now);
    tx.run(
      "INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,generation,payload,state,attempt_id) VALUES (?,'ticket',?,'conv_note','{}','{}','uncertain','attempt')",
      ['conv_note:' + opener, ticket.id],
    );
    step_attempts.settle_opener(tx, newer.step_attempt!.attempt_id, { kind: 'uncertain' }, now);
  });
  const unresolved = capture();
  expect(unresolved.revision).not.toEqual(before.revision);
  expect(unresolved.body.unresolved_decision_feedback).toEqual([
    expect.objectContaining({ status: 'uncertain', message: expect.any(String) }),
  ]);
  db.write((tx) =>
    tx.run(
      "UPDATE recipient_deliveries SET state='delivered' WHERE submission_id='conv_note:'||?",
      [opener],
    ),
  );
  const resolved = capture();
  expect(resolved.revision).not.toEqual(unresolved.revision);
  expect(resolved.body.unresolved_decision_feedback).toEqual([]);
});

// Without a Consequences gate, final approval must persist the result and finish the Ticket.
test('a workflow without Consequences completes on final approval', () => {
  const db = fixture();
  const base = create(db).workflow;
  const workflow = {
    ...base,
    specialist_skill: null,
    fields: base.fields.filter((field) => field.id !== 'consequences'),
    stages: base.stages.filter((stage) => stage.gating_field !== 'consequences'),
  };
  let ticket = create(db, { workflow });
  ticket = advance(db, ticket, 'needs_implementation');
  ticket = propose(db, ticket, 'Complete');
  ticket = accept(db, ticket, 'implementation');
  expect(ticket).toMatchObject({ stage: 'done', field_values: { implementation: 'Complete' } });
});
// Risk: the startup audit records a saved Ticket that no longer loads through `apply()`, and an
// observer that parses the broken values throws, so the server never starts. Nothing else runs
// the audit against stored values that do not parse.
test('the startup audit records Tickets whose saved values no longer parse', () => {
  const db = fixture();
  const workflow = create(db).id;
  const holder = create(db).id;
  db.write((tx) => {
    tx.run("UPDATE tickets SET workflow_json='{' WHERE id=?", [workflow]);
    tx.run("UPDATE tickets SET ceiling_holder='{' WHERE id=?", [holder]);
  });
  const issues = db.write((tx) => record_ticket_integrity(tx, now));
  expect(issues.map((issue) => issue.detail.ticket_id).sort()).toEqual([workflow, holder].sort());
  expect(
    db.read((sql) =>
      sql.all('SELECT id FROM tickets WHERE integrity_error_reason IS NOT NULL ORDER BY id'),
    ),
  ).toEqual([workflow, holder].sort().map((id) => ({ id })));
});
