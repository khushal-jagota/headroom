/**
 * The Step Attempt step on the live claim shapes. The risk is live data: an in-flight opener
 * that loses its attempt can no longer return its decision notes, and the Ticket stalls.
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
import { step_attempts_step } from './ts_20261206_step_attempts.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === step_attempts_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('converts each claim shape into one attempt and keeps the opener a late outcome needs', () => {
  const root = mkdtempSync(join(tmpdir(), 'step-attempts-'));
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
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,pending_proposal,worker_step_claim,worker_step_claim_revision) VALUES (?,'T','claude',?,'done','{}',1,?,'{}','m',?,?,?)",
  );
  const opener = db.prepare(
    "INSERT INTO worker_step_dispatch_intents VALUES (?,?,?,'dispatch_started')",
  );
  // [id, stage, pending proposal, claim, revision]
  ticket.run('t_out', 'needs_plan', 10, null, 'out', 4);
  opener.run('t_out', 3, 'worker_step_message_t_out:3');
  opener.run('t_out', 4, 'worker_step_message_t_out:4');
  ticket.run('t_errored', 'needs_plan', 11, null, 'errored', 6);
  opener.run('t_errored', 5, 'worker_step_message_t_errored:5');
  // A paired-stage opener came back queued: the claim rested at the next revision.
  ticket.run('t_waiting', 'needs_talk', 12, null, 'none', 8);
  opener.run('t_waiting', 7, 'worker_step_message_t_waiting:7');
  db.prepare("INSERT INTO ticket_paired_stage_openers VALUES ('t_waiting','needs_talk',12)").run();
  ticket.run('t_due', 'needs_plan', 13, null, 'none', 2);
  ticket.run('t_parked', 'needs_plan', 14, '{"field":"plan","body":"x"}', 'none', 3);
  ticket.run('t_done', 'done', 15, null, 'none', 9);
  db.prepare(
    "INSERT INTO manager_wakes (source_kind,source_revision,summary,created_at,target_kind,target_id) VALUES ('worker_error',40,'s',1,'chief','chief')",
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
        'SELECT ticket_id,state,opener_message_id,opener_dispatch,updated_at FROM ticket_step_attempts ORDER BY ticket_id',
      )
      .all(),
    [
      {
        ticket_id: 't_due',
        state: 'queued',
        opener_message_id: null,
        opener_dispatch: null,
        updated_at: 13,
      },
      {
        ticket_id: 't_errored',
        state: 'errored',
        opener_message_id: 'worker_step_message_t_errored:5',
        opener_dispatch: 'dispatch_started',
        updated_at: 11,
      },
      {
        ticket_id: 't_out',
        state: 'active',
        opener_message_id: 'worker_step_message_t_out:4',
        opener_dispatch: 'dispatch_started',
        updated_at: 10,
      },
      {
        ticket_id: 't_waiting',
        state: 'waiting',
        opener_message_id: 'worker_step_message_t_waiting:7',
        opener_dispatch: 'dispatch_started',
        updated_at: 12,
      },
    ],
  );
  // New attempt ids continue above every old claim revision and worker-error notice.
  assert.deepEqual(
    after.prepare('SELECT MIN(attempt_id) AS first FROM ticket_step_attempts').get(),
    {
      first: 41,
    },
  );
  after.close();
});
