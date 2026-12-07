/**
 * The notice-keys step on live shapes. The risk is the deploy: a review notice already sent for a
 * parked proposal must keep its state under the new key, or every parked review goes again.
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
import { notice_keys_step } from './ts_20261214_notice_keys.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex((step) => step.revision === notice_keys_step.revision);
const before = SCHEMA_STEPS.slice(0, index);

it('keys the notice of each parked proposal by its field and keeps its state', () => {
  const root = mkdtempSync(join(tmpdir(), 'notice-keys-'));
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
  db.prepare(
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,pending_proposal,proposal_id,ceiling_holder,manager_kind,manager_id) VALUES ('t','T','claude','needs_plan','done','{}',1,1,'{}','m','{\"field\":\"plan\",\"body\":\"x\"}',3,'{\"kind\":\"manager\",\"id\":\"mg\"}','chief',NULL)",
  ).run();
  const need = db.prepare(
    "INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,created_at,updated_at) VALUES (?,'review_notice','t','manager','mg','s',?,1,1)",
  );
  // The parked proposal's notice went. An older proposal's notice is still settling.
  need.run('review_notice:t:3:manager:mg', 'done');
  need.run('review_notice:t:2:manager:mg', 'stopping');
  db.close();

  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: SCHEMA_STEPS.at(-1)!.revision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const after = new BetterSqlite3(path, { readonly: true });
  assert.deepEqual(after.prepare('SELECT need_key,state FROM needs ORDER BY need_key').all(), [
    { need_key: 'review_notice:t:2:manager:mg', state: 'stopping' },
    { need_key: 'review_notice:t:plan:manager:mg', state: 'done' },
  ]);
  after.close();
});
