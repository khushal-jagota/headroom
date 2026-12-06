/**
 * The needs step on live wake shapes. The risk is the cutover: a notice already sent must not
 * go again, and a notice that never reached delivery must not be lost.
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
import { needs_step } from './ts_20261208_needs.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === needs_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('keeps sent notices done, opens unsent ones, and withholds an alert that never went', () => {
  const root = mkdtempSync(join(tmpdir(), 'needs-step-'));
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
  db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES ('p','P',0,0)").run();
  db.prepare(
    "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES ('mg','M','p','codex','m',0,0)",
  ).run();
  const ticket = db.prepare(
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,pending_proposal,proposal_id,ceiling_holder,manager_kind,manager_id) VALUES (?,'T','claude','needs_plan','done','{}',1,1,'{}','m',?,?,?,'manager','mg')",
  );
  const parked = '{"field":"plan","body":"x"}';
  const holder = '{"kind":"manager","id":"mg"}';
  ticket.run('t_sent', parked, 3, holder);
  ticket.run('t_unsent', parked, 4, holder);
  ticket.run('t_errored', null, 0, '{"kind":"owner","id":"owner"}');
  ticket.run('t_withheld', null, 0, '{"kind":"owner","id":"owner"}');
  const attempt = db.prepare(
    "INSERT INTO ticket_step_attempts(attempt_id,ticket_id,stage,state,error_reason,opened_at,updated_at) VALUES (?,?,'needs_plan','errored','broke',1,1)",
  );
  attempt.run(50, 't_errored');
  attempt.run(51, 't_withheld');
  const wake = db.prepare(
    "INSERT INTO manager_wakes (id,manager_id,ticket_id,source_kind,source_revision,summary,created_at,target_kind,target_id,source_conversation_id) VALUES (?,'mg',?,?,?,?,1,'manager','mg',?)",
  );
  wake.run(1, 't_sent', 'proposal', 3, 'sent proposal', null);
  wake.run(2, 't_unsent', 'proposal', 4, 'unsent proposal', null);
  wake.run(3, 't_errored', 'worker_error', 50, 'sent error', null);
  wake.run(4, 't_errored', 'turn_failure', 9, 'unsent turn failure', 'c1');
  wake.run(5, 't_errored', 'turn_failure', 8, 'sent turn failure', 'c1');
  db.prepare(
    "INSERT INTO manager_wake_batches(id,manager_id,sender_message_id,message,status,created_at,updated_at,target_kind,target_id) VALUES (1,'mg','b1','m','delivered',1,1,'manager','mg'),(2,'mg','b2','m','refused',1,1,'manager','mg')",
  ).run();
  // Wakes 1, 3 and 5 reached delivery. Wake 2 sat only in a refused batch.
  db.prepare('INSERT INTO manager_wake_batch_members VALUES (1,1),(1,3),(1,5),(2,2)').run();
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
      .prepare('SELECT need_key,state,recipient_kind,recipient_id FROM needs ORDER BY need_key')
      .all(),
    [
      {
        need_key: 'error_alert:t_errored:50',
        state: 'done',
        recipient_kind: 'manager',
        recipient_id: 'mg',
      },
      {
        need_key: 'review_notice:t_sent:3:manager:mg',
        state: 'done',
        recipient_kind: 'manager',
        recipient_id: 'mg',
      },
      {
        need_key: 'review_notice:t_unsent:4:manager:mg',
        state: 'open',
        recipient_kind: 'manager',
        recipient_id: 'mg',
      },
      {
        need_key: 'turn_failure_notice:c1:9',
        state: 'open',
        recipient_kind: 'manager',
        recipient_id: 'mg',
      },
    ],
  );
  assert.deepEqual(
    after
      .prepare(
        'SELECT attempt_id,error_alert_withheld FROM ticket_step_attempts ORDER BY attempt_id',
      )
      .all(),
    [
      { attempt_id: 50, error_alert_withheld: 0 },
      { attempt_id: 51, error_alert_withheld: 1 },
    ],
  );
  const wake_tables = after
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'manager_wake%'")
    .get() as { n: number };
  assert.equal(wake_tables.n, 0);
  after.close();
});
