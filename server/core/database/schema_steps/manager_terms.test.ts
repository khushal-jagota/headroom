import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { it } from 'vitest';
import { application_schema_seed } from '../admission.ts';
import { applySchemaSteps, createDatabaseFromSeed } from '../index.ts';
import { PYTHON_BASELINE_SEED } from './baseline.ts';
import { SCHEMA_STEPS } from './contracts.ts';
import { manager_terms_step } from './ts_20261217_manager_terms.ts';

it('converts old Manager principals and history without changing IDs or message text', () => {
  const root = mkdtempSync(join(tmpdir(), 'manager-terms-'));
  const path = join(root, 'test.sqlite');
  const before = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === manager_terms_step.revision),
  );
  function step(steps: typeof SCHEMA_STEPS, expected_statements: readonly string[] | null) {
    applySchemaSteps(path, steps, {
      head_revision: steps.at(-1)!.revision,
      expected_statements,
      refuse_pending: false,
      baseline: PYTHON_BASELINE_SEED,
    });
  }
  try {
    createDatabaseFromSeed(path, PYTHON_BASELINE_SEED, () => {}).close();
    step(before, null);
    const old_principal = { kind: 'sprint_item', id: 'si_sample' };
    const new_principal = { kind: 'manager', id: 'si_sample' };
    const text =
      'Historical message refers to sprint_item and /files/sprint-items/si_sample/one.md.';
    let db = new BetterSqlite3(path);
    try {
      db.prepare("INSERT INTO machines VALUES ('fixture','Home','server','cyan',1)").run();
      db.prepare(
        `INSERT INTO conversations
        (conversation_id,backend_key,workspace_folder,role_text,identity_environment_variables,
          access,vendor_session_cursor,created_at,machine_id)
        VALUES ('conversation','claude','/fixtures/home','Sprint Item supervisor: PLAN_SPRINT_ITEM_ID',?,'full','original-session',1,'fixture')`,
      ).run(
        JSON.stringify([
          ['PLAN_ACTOR', 'sprint_item_supervisor'],
          ['PLAN_SPRINT_ITEM_ID', 'si_sample'],
          ['PLAN_MANAGER_ID', 'si_conflict'],
        ]),
      );
      db.prepare("INSERT INTO conversation_events VALUES ('conversation',1,'prompt',?,1)").run(
        JSON.stringify({ sender: old_principal, text }),
      );
      db.prepare(
        "INSERT INTO conversation_held_prompts (held_prompt_id,conversation_id,position,payload) VALUES ('held','conversation',0,?)",
      ).run(
        JSON.stringify({
          recipient: old_principal,
          canonical: JSON.stringify({ recipient: old_principal, text }),
        }),
      );
      db.prepare("INSERT INTO notification_preferences VALUES ('managers','errored',1,1)").run();
    } finally {
      db.close();
    }

    assert.throws(
      () => step(SCHEMA_STEPS, application_schema_seed.statements),
      /Conflicting saved Manager identity/,
    );
    db = new BetterSqlite3(path);
    try {
      assert.equal(
        db.prepare('SELECT version_num FROM alembic_version').pluck().get(),
        before.at(-1)!.revision,
      );
      assert.equal(
        db
          .prepare("SELECT json_extract(payload,'$.sender.kind') FROM conversation_events")
          .pluck()
          .get(),
        old_principal.kind,
      );
      db.prepare(
        "UPDATE conversations SET identity_environment_variables=json_set(identity_environment_variables,'$[2][1]','si_sample')",
      ).run();
    } finally {
      db.close();
    }

    step(SCHEMA_STEPS, application_schema_seed.statements);
    db = new BetterSqlite3(path, { readonly: true });
    try {
      const row = db.prepare('SELECT * FROM conversations').get() as Record<string, string>;
      assert.deepEqual(JSON.parse(row.identity_environment_variables!), [
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'si_sample'],
      ]);
      assert.equal(row.role_text, 'Manager: PLAN_MANAGER_ID');
      assert.equal(row.workspace_folder, '/fixtures/home');
      assert.equal(row.vendor_session_cursor, 'original-session');
      assert.equal(
        db.prepare('SELECT owner_id FROM conversation_history_catalog').pluck().get(),
        'si_sample',
      );
      const payload = JSON.parse(
        db.prepare('SELECT payload FROM conversation_events').pluck().get() as string,
      );
      const held = JSON.parse(
        db.prepare('SELECT payload FROM conversation_held_prompts').pluck().get() as string,
      );
      assert.deepEqual(payload, { sender: new_principal, text });
      assert.deepEqual(held.recipient, new_principal);
      assert.deepEqual(JSON.parse(held.canonical), { recipient: new_principal, text });
      assert.equal(
        db.prepare('SELECT sender_kind FROM conversation_search_documents').pluck().get(),
        'manager',
      );
      assert.deepEqual(
        db.prepare('SELECT subject_key, enabled FROM notification_preferences').all(),
        [{ subject_key: 'managers', enabled: 1 }],
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
