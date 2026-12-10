/**
 * The stage ownership rename on live shapes. The risk is the deploy: a stored value the parser no
 * longer accepts breaks its Worker type or Ticket, and a wrong mapping changes how a stage runs.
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
import { stage_ownership_names_step } from './ts_20261215_stage_ownership_names.ts';
import { BASELINE_SEED } from './testing/steps.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const index = SCHEMA_STEPS.findIndex(
  (step) => step.revision === stage_ownership_names_step.revision,
);
const before = SCHEMA_STEPS.slice(0, index);
const stage = (id: string, ownership_mode: string | null) => ({
  id,
  label: id,
  gating_field: ownership_mode === null ? null : id,
  is_terminal: ownership_mode === null,
  ownership_mode,
  instructions: '',
});
const stages = [
  stage('a', 'worker'),
  stage('b', 'user'),
  stage('c', 'paired'),
  stage('d', 'worker'),
  stage('done', null),
];

it('renames each stored stage by what it does today, in both stores, in order', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-ownership-names-'));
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
    "INSERT INTO worker_types(worker_type,position,definition_json,updated_at) VALUES ('w',0,?,1)",
  ).run(JSON.stringify({ worker_type: 'w', label: 'W', stages, fields: [] }));
  db.prepare(
    "INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id,ceiling_holder,manager_kind,manager_id) VALUES ('t','T','claude','a','done','{}',1,1,?,'m','{\"kind\":\"owner\"}','chief',NULL)",
  ).run(JSON.stringify({ label: 'W', guidance: '', stages, fields: [] }));
  db.close();

  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: SCHEMA_STEPS.at(-1)!.revision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  const after = new BetterSqlite3(path, { readonly: true });
  const renamed = [
    stage('a', 'agent'),
    stage('b', 'paired'),
    stage('c', 'agent'),
    stage('d', 'agent'),
    stage('done', null),
  ];
  const type = after.prepare('SELECT definition_json FROM worker_types').get() as {
    definition_json: string;
  };
  const ticket = after.prepare('SELECT workflow_json FROM tickets').get() as {
    workflow_json: string;
  };
  after.close();
  assert.deepEqual(JSON.parse(type.definition_json).stages, renamed);
  assert.deepEqual(JSON.parse(ticket.workflow_json).stages, renamed);
});
