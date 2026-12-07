/**
 * The attempt-resumes step on live recovery shapes. The risk is the cutover: an attempt that
 * deploy recovery meant to resume must resume once, without repeating notes that arrived, and an
 * alert that recovery withheld for another reason must not go out now that the flag is gone.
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
import { attempt_resumes_step } from './ts_20261211_attempt_resumes.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === attempt_resumes_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('resumes the attempts deploy recovery held once, and records other withheld alerts as sent', () => {
  const root = mkdtempSync(join(tmpdir(), 'attempt-resumes-'));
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
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,manager_kind) VALUES (?,'T','claude','needs_plan','done','{}',1,1,'{}','m','chief')",
  );
  for (const id of ['t_deploy', 't_withheld', 't_alerted']) ticket.run(id);
  const attempt = db.prepare(
    "INSERT INTO ticket_step_attempts(attempt_id,ticket_id,stage,state,error_reason,error_alert_withheld,decision_notes,opened_at,updated_at) VALUES (?,?,'needs_plan','errored',?,?,?,1,1)",
  );
  attempt.run(
    10,
    't_deploy',
    'interrupted by a deploy',
    1,
    '[{"operation_id":"d1","text":"Note."}]',
  );
  attempt.run(20, 't_withheld', 'recovery delivery is uncertain', 1, '[]');
  attempt.run(30, 't_alerted', 'broke', 0, '[]');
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
        'SELECT ticket_id,state,error_reason,decision_notes,resume_count,resume_reason FROM ticket_step_attempts ORDER BY attempt_id',
      )
      .all(),
    [
      {
        ticket_id: 't_deploy',
        state: 'closed',
        error_reason: 'interrupted by a deploy',
        decision_notes: '[{"operation_id":"d1","text":"Note."}]',
        resume_count: 0,
        resume_reason: null,
      },
      {
        ticket_id: 't_withheld',
        state: 'errored',
        error_reason: 'recovery delivery is uncertain',
        decision_notes: '[]',
        resume_count: 0,
        resume_reason: null,
      },
      {
        ticket_id: 't_alerted',
        state: 'errored',
        error_reason: 'broke',
        decision_notes: '[]',
        resume_count: 0,
        resume_reason: null,
      },
      {
        ticket_id: 't_deploy',
        state: 'queued',
        error_reason: null,
        decision_notes: '[]',
        resume_count: 1,
        resume_reason: 'interrupted by a deploy',
      },
    ],
  );
  const resumed = after
    .prepare("SELECT attempt_id FROM ticket_step_attempts WHERE state='queued'")
    .get() as { attempt_id: number };
  // The resume gets its opener. The withheld alert counts as sent, and the visible one is left
  // for the rule set to derive.
  assert.deepEqual(
    after.prepare('SELECT need_key,state,recipient_kind FROM needs ORDER BY need_key').all(),
    [
      { need_key: 'error_alert:t_withheld:20', state: 'done', recipient_kind: 'chief' },
      {
        need_key: `step_opener:t_deploy:${resumed.attempt_id}`,
        state: 'open',
        recipient_kind: 'ticket',
      },
    ],
  );
  after.close();
});
