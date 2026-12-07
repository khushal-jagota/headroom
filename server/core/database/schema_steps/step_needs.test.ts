/**
 * The step-needs step on live attempt and note shapes. The risk is the cutover: a note that has
 * not reached the Worker must ride its Ticket's open attempt, a delivered one must not travel
 * again, and each open attempt needs its step opener in the state its runner is in.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { applySchemaSteps, createDatabaseFromSeed } from '../index.ts';
import { application_schema_seed } from '../admission.ts';
import { SCHEMA_STEPS } from './contracts.ts';
import { step_needs_step } from './ts_20261209_step_needs.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === step_needs_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('moves undelivered notes onto the open attempt and gives each open attempt its opener need', () => {
  const root = mkdtempSync(join(tmpdir(), 'step-needs-'));
  roots.push(root);
  const path = join(root, 'test.sqlite');
  createDatabaseFromSeed(path, BASELINE_SEED, () => {}).close();
  applySchemaSteps(path, before, {
    head_revision: before.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const db = new BetterSqlite3(path);
  db.prepare(
    "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('m','Home','server','cyan',1)",
  ).run();
  const ticket = db.prepare(
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id) VALUES (?,'T','claude','needs_plan','done','{}',1,1,'{}','m')",
  );
  for (const id of ['t_queued', 't_active', 't_waiting']) ticket.run(id);
  const attempt = db.prepare(
    "INSERT INTO ticket_step_attempts(attempt_id,ticket_id,stage,state,opener_message_id,opener_dispatch,opened_at,updated_at) VALUES (?,?,'needs_plan',?,?,?,1,1)",
  );
  attempt.run(1, 't_queued', 'closed', 'opener_1', 'dispatch_started');
  attempt.run(2, 't_queued', 'queued', null, null);
  attempt.run(3, 't_active', 'active', 'opener_3', 'dispatch_started');
  attempt.run(4, 't_waiting', 'waiting', 'opener_4', 'dispatch_started');
  const note = db.prepare(
    "INSERT INTO ticket_decision_messages(decision_id,ticket_id,action,field,proposal_id,sender_kind,sender_id,request_json,model_text,created_at,conversation_id,travel_state,sender_message_id) VALUES (?,?,'sent back','plan',1,'owner','owner','{}',?,?,?,?,?)",
  );
  // Waiting for the next opener.
  note.run('d_waiting', 't_queued', 'Waiting note.', 2, null, 'waiting', 'd_waiting');
  // Sent in an opener whose ledger outcome is refused: it did not arrive.
  note.run('d_refused', 't_queued', 'Refused note.', 1, 'c', 'sent', 'opener_1|decision|d_refused');
  // Sent in an opener the ledger holds as delivered.
  note.run(
    'd_delivered',
    't_active',
    'Delivered note.',
    1,
    'c',
    'sent',
    'opener_3|decision|d_delivered',
  );
  const ledger = db.prepare(
    "INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,generation,payload,state,attempt_id) VALUES (?,'ticket','t','c','{}','{}',?,'a')",
  );
  ledger.run('c:opener_1', 'refused');
  ledger.run('c:opener_3', 'delivered');
  db.close();

  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: SCHEMA_STEPS.at(-1)!.revision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const after = new BetterSqlite3(path, { readonly: true });
  assert.deepEqual(
    after
      .prepare('SELECT attempt_id,decision_notes FROM ticket_step_attempts ORDER BY attempt_id')
      .all()
      .map((row) => {
        const { attempt_id, decision_notes } = row as {
          attempt_id: number;
          decision_notes: string;
        };
        return [attempt_id, JSON.parse(decision_notes)];
      }),
    [
      [1, []],
      [
        2,
        [
          { operation_id: 'd_refused', text: 'Refused note.' },
          { operation_id: 'd_waiting', text: 'Waiting note.' },
        ],
      ],
      [3, []],
      [4, []],
    ],
  );
  assert.deepEqual(
    after.prepare('SELECT need_key,state,submission_id FROM needs ORDER BY need_key').all(),
    [
      { need_key: 'step_opener:t_active:3', state: 'in_flight', submission_id: 'opener_3' },
      { need_key: 'step_opener:t_queued:2', state: 'open', submission_id: null },
      { need_key: 'step_opener:t_waiting:4', state: 'done', submission_id: null },
    ],
  );
  const notes_table = after
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='ticket_decision_messages'")
    .get() as { n: number };
  assert.equal(notes_table.n, 0);
  after.close();
});
