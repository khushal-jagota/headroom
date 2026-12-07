/**
 * The memory-notices step on live shapes. The risk is the cutover from the old Ticket scan: a
 * Worker compacted mid-step and not yet told must still hear once, and one already told must not
 * hear again.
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
import { memory_notices_step } from './ts_20261212_memory_notices.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === memory_notices_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('opens a memory notice for a Worker compacted mid-step and not yet told', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-notices-'));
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
  const prompt = db.prepare(
    "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES(?,?,'prompt',json_object('sender_message_id',?),0)",
  );
  // Each Worker's opener is at 2 and the compaction at 5. 'told' had its notice at 6, with an
  // uncertain delivery, which may have arrived.
  for (const [id, backlogged] of [
    ['owed', 0],
    ['told', 0],
    ['paused', 1],
  ] as const) {
    db.prepare(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,working_turn_compacted_through_sequence,machine_id) VALUES(?,'codex','/','full',0,5,'m')",
    ).run(id);
    db.prepare(
      "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,manager_kind,conversation_id,is_backlogged) VALUES (?,'T','claude','needs_plan','done','{}',1,1,'{}','m','chief',?,?)",
    ).run(id, id, backlogged);
    db.prepare(
      "INSERT INTO ticket_step_attempts(ticket_id,stage,state,opened_at,updated_at) VALUES (?,'needs_plan','active',1,1)",
    ).run(id);
    prompt.run(id, 2, `worker_step_message_${id}`);
  }
  db.prepare(
    "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('told',6,'prompt_delivery_uncertain',json_object('sender_message_id','worker_step_memory_notice_0'),0)",
  ).run();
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
      .prepare(
        'SELECT ticket_id,compacted_through_sequence FROM ticket_step_attempts ORDER BY ticket_id',
      )
      .all(),
    [
      { ticket_id: 'owed', compacted_through_sequence: 5 },
      { ticket_id: 'paused', compacted_through_sequence: 5 },
      { ticket_id: 'told', compacted_through_sequence: null },
    ],
  );
  // The backlogged Ticket's notice opens too; the mover holds it until the backlog ends.
  assert.deepEqual(after.prepare('SELECT need_key,state FROM needs ORDER BY need_key').all(), [
    { need_key: 'memory_notice:owed:1:5', state: 'open' },
    { need_key: 'memory_notice:paused:3:5', state: 'open' },
  ]);
  after.close();
});
