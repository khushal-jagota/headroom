/**
 * The needs step on live wake shapes. The risk is the cutover: a notice already sent must not
 * go again, and a notice that never reached delivery must not be lost.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { applySchemaSteps, createDatabaseFromSeed, SEED_STATEMENT_QUERY } from '../index.ts';
import { application_schema_seed } from '../admission.ts';
import { SCHEMA_STEPS } from './contracts.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const LIVE_REVISION = 'ts_20261203_recap_requests';
// Ordered schema statements from the 5 Dec release, 734655e0ac3378f775c417ed42319e2c03b3807f.
const LIVE_STATEMENTS_SHA256 = '1be3293e38eb0cdd34820ba2fc501c949b52339b697a728cb333bcedc1ec0625';
const firstNewStep = SCHEMA_STEPS.findIndex((step) => step.previous_revision === LIVE_REVISION);

it('preserves wake delivery and withheld alerts from the 5 Dec schema through the final schema', () => {
  const root = mkdtempSync(join(tmpdir(), 'needs-step-'));
  roots.push(root);
  const path = join(root, 'test.sqlite');
  createDatabaseFromSeed(path, BASELINE_SEED, () => {}).close();
  applySchemaSteps(path, SCHEMA_STEPS.slice(0, firstNewStep), {
    head_revision: LIVE_REVISION,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const db = new BetterSqlite3(path);
  const liveStatements = db.prepare(SEED_STATEMENT_QUERY).pluck().all();
  assert.equal(
    createHash('sha256').update(JSON.stringify(liveStatements)).digest('hex'),
    LIVE_STATEMENTS_SHA256,
  );
  db.prepare(
    "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('m','Home','server','cyan',1)",
  ).run();
  db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES ('p','P',0,0)").run();
  db.prepare(
    "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES ('mg','M','p','codex','m',0,0)",
  ).run();
  const ticket = db.prepare(
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,pending_proposal,pending_proposal_revision,ceiling_holder,manager_kind,manager_id,worker_step_claim,worker_step_claim_revision) VALUES (?,'T','claude','needs_plan','done','{}',1,1,'{}','m',?,?,?,'manager','mg',?,?)",
  );
  const parked = '{"field":"plan","body":"x"}';
  const holder = '{"kind":"manager","id":"mg"}';
  const owner = '{"kind":"owner","id":"owner"}';
  ticket.run('t_sent', parked, 3, holder, 'none', 0);
  ticket.run('t_unsent', parked, 4, holder, 'none', 0);
  ticket.run('t_error_handed_off', null, 0, owner, 'errored', 50);
  ticket.run('t_error_unsent', null, 0, owner, 'errored', 50);
  ticket.run('t_error_withheld', null, 0, owner, 'errored', 51);
  const wake = db.prepare(
    "INSERT INTO manager_wakes (id,manager_id,ticket_id,source_kind,source_revision,summary,created_at,target_kind,target_id,source_conversation_id) VALUES (?,'mg',?,?,?,?,1,'manager','mg',?)",
  );
  wake.run(1, 't_sent', 'proposal', 3, 'sent proposal', null);
  wake.run(2, 't_unsent', 'proposal', 4, 'unsent proposal', null);
  wake.run(3, 't_error_handed_off', 'worker_error', 50, 'handed-off error', null);
  wake.run(4, 't_error_handed_off', 'turn_failure', 9, 'unsent turn failure', 'c1');
  wake.run(5, 't_error_handed_off', 'turn_failure', 8, 'sent turn failure', 'c1');
  wake.run(6, 't_error_unsent', 'worker_error', 50, 'unsent error', null);
  // An older wake on this Ticket does not stand in for its current withheld alert.
  wake.run(7, 't_error_withheld', 'worker_error', 50, 'older error', null);
  db.prepare(
    "INSERT INTO manager_wake_batches(id,manager_id,sender_message_id,message,status,created_at,updated_at,target_kind,target_id) VALUES (1,'mg','b1','m','delivered',1,1,'manager','mg'),(2,'mg','b2','m','refused',1,1,'manager','mg'),(3,'mg','b3','m','offering',1,1,'manager','mg')",
  ).run();
  db.prepare('INSERT INTO manager_wake_batch_members VALUES (1,1),(1,5),(2,2),(2,6),(3,3)').run();
  db.close();

  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: application_schema_seed.alembicRevision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const after = new BetterSqlite3(path, { readonly: true });
  const manager = after
    .prepare("SELECT manager_id FROM manager_id_replacements WHERE legacy_id='mg'")
    .pluck()
    .get();
  assert.match(String(manager), /^m_/);
  assert.deepEqual(
    after
      .prepare(
        "SELECT need_key,state,recipient_kind,recipient_id FROM needs WHERE kind!='error_alert' ORDER BY need_key",
      )
      .all(),
    [
      {
        need_key: `review_notice:t_sent:plan:manager:${manager}`,
        state: 'done',
        recipient_kind: 'manager',
        recipient_id: manager,
      },
      {
        need_key: `review_notice:t_unsent:plan:manager:${manager}`,
        state: 'open',
        recipient_kind: 'manager',
        recipient_id: manager,
      },
      {
        need_key: 'turn_failure_notice:c1:9',
        state: 'open',
        recipient_kind: 'manager',
        recipient_id: manager,
      },
    ],
  );
  assert.deepEqual(
    after
      .prepare(
        'SELECT n.ticket_id,a.state AS attempt_state,n.state,n.recipient_kind,n.recipient_id,n.summary IS NULL AS withheld ' +
          'FROM needs n LEFT JOIN ticket_step_attempts a ' +
          "ON n.need_key='error_alert:'||a.ticket_id||':'||a.attempt_id " +
          "WHERE n.kind='error_alert' ORDER BY n.ticket_id",
      )
      .all(),
    [
      {
        ticket_id: 't_error_handed_off',
        attempt_state: 'errored',
        state: 'done',
        recipient_kind: 'manager',
        recipient_id: manager,
        withheld: 0,
      },
      {
        ticket_id: 't_error_unsent',
        attempt_state: 'errored',
        state: 'open',
        recipient_kind: 'manager',
        recipient_id: manager,
        withheld: 0,
      },
      {
        ticket_id: 't_error_withheld',
        attempt_state: 'errored',
        state: 'done',
        recipient_kind: 'manager',
        recipient_id: manager,
        withheld: 1,
      },
    ],
  );
  after.close();
});
