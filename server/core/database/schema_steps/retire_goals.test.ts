/**
 * The goals step on the five live goal shapes: what each holder page gains, what the files
 * keep, and that the database still checks out after the drop.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { applySchemaSteps, createDatabaseFromSeed } from '../index.ts';
import { application_schema_seed } from '../admission.ts';
import { SCHEMA_STEPS } from './contracts.ts';
import { retire_goals_step } from './ts_20261203_retire_goals.ts';
import { BASELINE_SEED } from './testing/steps.ts';
import { prepare_document } from '../../../pages/logic/documents.ts';
import {
  export_goal_files,
  remove_goal_files,
} from '../../../environments/updates/retired_goal_files.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const retire_goals_index = SCHEMA_STEPS.findIndex(
  (step) => step.revision === retire_goals_step.revision,
);
const before = SCHEMA_STEPS.slice(0, retire_goals_index);
const checklist = (id: string, states: string[]) => ({
  type: 'checklist',
  id,
  items: states.map((state, index) => ({ id: `${id}_${index}`, label: `Item ${index}`, state })),
});
const page = (title: string, blocks: unknown[]) =>
  JSON.stringify({ kind: 'headroom.page', version: 1, title, summary: 'Why', blocks });

/** Shapes copied from the live goals on 3 Dec 2026, with made-up ids and text. */
function seed(path: string): void {
  const db = new BetterSqlite3(path);
  const now = 1_790_000_000;
  db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES ('p','P',?,?)").run(
    now,
    now,
  );
  const manager = db.prepare(
    "INSERT INTO managers (id,title,project_id,manager_backend,manager_model,created_at,updated_at,settled,page,page_revision) VALUES (?,?,'p','claude','m',?,?,1,?,?)",
  );
  // Wren: a holder page already exists. The others have none.
  manager.run(
    'si_wren',
    'Ship Wren',
    now,
    now,
    // `wl` and `wl_1` clash with the goal's checklist and one of its items.
    page('Wren', [
      { type: 'text', id: 'w1', text: 'Hi' },
      { type: 'text', id: 'wl', text: 'Same id' },
      checklist('wren_list', ['open']),
    ]),
    3,
  );
  manager.run('si_ui', 'Core UI', now, now, null, 0);
  manager.run(
    'si_backend',
    'Backend',
    now,
    now,
    page('Backend', [{ type: 'text', id: 'b1', text: 'x' }]),
    1,
  );
  manager.run('si_conversation', 'Conversation', now, now, null, 0);
  db.prepare('INSERT OR REPLACE INTO chief_page (singleton,page,page_revision) VALUES (1,?,7)').run(
    page('Chief', [{ type: 'text', id: 'c1', text: 'Chief page' }]),
  );
  const goal = db.prepare(
    "INSERT INTO goals (id,project_id,title,why,kind,active,completed,deadline,primary_chart,page,revision,created_at,updated_at,employee_backend,employee_launch_model,primary_checklist_block_id,completion_rule,completion_date,holder_kind,holder_id) VALUES (?,'p',?,'why','binary',?,0,?,NULL,?,1,?,?,'claude','m',?,NULL,?,?,?)",
  );
  goal.run(
    'goal_wren',
    'Ship Wren',
    1,
    '2026-11-12',
    page('Wren goal', [checklist('wl', ['done', 'open'])]),
    now,
    now,
    'wl',
    null,
    'manager',
    'si_wren',
  );
  goal.run(
    'goal_ui',
    'Core UI',
    0,
    null,
    page('UI goal', [checklist('ul', ['open'])]),
    now,
    now,
    'ul',
    null,
    'manager',
    'si_ui',
  );
  goal.run(
    'goal_pace',
    'Shipping pace',
    0,
    null,
    page('Pace', [
      {
        type: 'segmented',
        id: 's',
        views: [{ id: 'v', label: 'All', blocks: [{ type: 'text', id: 't', text: 'old charts' }] }],
      },
    ]),
    now,
    now,
    null,
    null,
    'chief',
    null,
  );
  goal.run(
    'goal_backend',
    'Backend units',
    1,
    null,
    page('Backend goal', [checklist('bl', ['done'])]),
    now,
    now,
    'bl',
    '2026-11-14',
    'manager',
    'si_backend',
  );
  goal.run(
    'goal_conversation',
    'Conversation',
    1,
    null,
    page('Conv goal', [checklist('cl', ['open'])]),
    now,
    now,
    'cl',
    null,
    'manager',
    'si_conversation',
  );
  db.prepare("INSERT INTO agents (agent_key,conversation_id) VALUES ('goal_goal_wren',NULL)").run();
  db.prepare(
    "UPDATE managers SET page=replace(page,'wren_list_0','wl_1') WHERE id='si_wren'",
  ).run();
  // A batched goal wake: its member row must go with it.
  db.prepare(
    "INSERT INTO manager_wakes (id,source_kind,source_revision,summary,created_at,target_kind,target_id) VALUES (1,'proposal',1,'s',?,'goal','goal_wren')",
  ).run(now);
  db.prepare(
    "INSERT INTO manager_wake_batches (id,sender_message_id,message,status,created_at,updated_at,target_kind,target_id) VALUES (1,'m','x','delivered',?,?,'goal','goal_wren')",
  ).run(now, now);
  db.prepare('INSERT INTO manager_wake_batch_members (batch_id,wake_id) VALUES (1,1)').run();
  // Stored messages from a Manager goal and to the Chief goal.
  db.prepare(
    "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('m','Home','server','cyan',1)",
  ).run();
  db.prepare(
    "INSERT INTO conversations (conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES ('c','claude','w','full',?,'m')",
  ).run(now);
  const event = db.prepare(
    "INSERT INTO conversation_events (conversation_id,sequence,kind,payload,created_at) VALUES ('c',?,?,?,?)",
  );
  event.run(
    1,
    'message_to_owner',
    '{"sender":{"kind":"goal","id":"goal_wren"},"recipient":{"kind":"owner","id":"owner"},"sender_label":"Ship Wren","n":1.10}',
    now,
  );
  event.run(
    2,
    'prompt',
    '{"sender":{"kind":"chief","id":"chief"},"recipient":{"kind":"goal","id":"goal_pace"},"text":"x"}',
    now,
  );
  db.close();
}

it('keeps every goal as files, gives each Manager its checklist headline, and drops goals', () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-retire-goals-'));
  roots.push(root);
  const path = join(root, 'planner.db');
  createDatabaseFromSeed(path, BASELINE_SEED, () => {}).close();
  applySchemaSteps(path, before, {
    head_revision: before.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  seed(path);
  for (const id of ['goal_wren', 'goal_pace']) {
    mkdirSync(join(root, 'files/goals', id, 'artifacts'), { recursive: true });
    writeFileSync(join(root, 'files/goals', id, 'artifacts/report.html'), id);
  }

  assert.deepEqual(export_goal_files(path, '2026-12-03').length, 5);
  const outcome = applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: SCHEMA_STEPS.at(-1)!.revision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: BASELINE_SEED,
  });
  assert.deepEqual(
    outcome.applied,
    SCHEMA_STEPS.slice(retire_goals_index).map((step) => step.revision),
  );
  remove_goal_files(path);

  const db = new BetterSqlite3(path, { readonly: true });
  const holder = (id: string) =>
    db.prepare('SELECT page,page_revision FROM managers WHERE id=?').get(id) as {
      page: string;
      page_revision: number;
    };
  // A holder page keeps its blocks and gains the goal as one section.
  const wren = JSON.parse(holder('si_wren').page);
  assert.deepEqual(
    wren.blocks.map((block: { id: string }) => block.id),
    ['w1', 'wl', 'wren_list', 'goal_wren'],
  );
  assert.equal(wren.blocks[3].title, 'Ship Wren');
  // Clashing IDs gain the goal's ID; the others stay; the page still saves.
  const list = wren.blocks[3].blocks[0];
  assert.equal(list.id, 'goal_wren.wl');
  assert.deepEqual(
    list.items.map((item: { id: string }) => item.id),
    ['wl_0', 'goal_wren.wl_1'],
  );
  assert.deepEqual(wren.headline, { block_id: 'goal_wren.wl', deadline: '2026-11-12' });
  assert.doesNotThrow(() => prepare_document(wren, () => 'new'));
  assert.equal(holder('si_wren').page_revision, 5);
  // A Manager with no page gets one, titled after the Manager.
  const ui = JSON.parse(holder('si_ui').page);
  assert.equal(ui.title, 'Core UI');
  assert.deepEqual(ui.headline, { block_id: 'ul' });
  assert.deepEqual(JSON.parse(holder('si_backend').page).headline, { block_id: 'bl' });
  assert.deepEqual(JSON.parse(holder('si_conversation').page).headline, { block_id: 'cl' });
  // The Chief goal is not copied into the Chief page.
  const chief = db.prepare('SELECT page,page_revision FROM chief_page').get() as {
    page: string;
    page_revision: number;
  };
  assert.deepEqual(JSON.parse(chief.page).blocks, [{ type: 'text', id: 'c1', text: 'Chief page' }]);
  assert.equal(chief.page_revision, 7);
  // No goal table, no goal agent, and the database still checks out.
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='goals'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM agents WHERE agent_key LIKE 'goal%'").get(), undefined);
  // Goal notices went with the goals. The needs step later replaced the wake tables.
  assert.equal(db.prepare("SELECT 1 FROM needs WHERE recipient_kind='goal'").get(), undefined);
  // A stored goal principal now names the goal's holder; nothing else in the event changes.
  assert.deepEqual(
    db
      .prepare(
        "SELECT payload FROM conversation_events WHERE conversation_id='c' ORDER BY sequence",
      )
      .pluck()
      .all(),
    [
      '{"sender":{"kind":"manager","id":"si_wren"},"recipient":{"kind":"owner","id":"owner"},"sender_label":"Ship Wren","n":1.10}',
      '{"sender":{"kind":"chief","id":"chief"},"recipient":{"kind":"chief","id":"chief"},"text":"x"}',
    ],
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();

  // Each record holds its whole row; the files sit beside it; the old folder is gone.
  const record = (folder: string) =>
    JSON.parse(readFileSync(join(root, folder, 'goal.json'), 'utf8'));
  const pace = record('files/chief/artifacts/goals/goal_pace');
  assert.equal(pace.title, 'Shipping pace');
  assert.equal(pace.page.blocks[0].type, 'segmented');
  assert.equal(
    readFileSync(join(root, 'files/chief/artifacts/goals/goal_pace/artifacts/report.html'), 'utf8'),
    'goal_pace',
  );
  const backend = record('files/sprint-items/si_backend/artifacts/goals/goal_backend');
  assert.equal(backend.completion_date, '2026-11-14');
  assert.equal(backend.outcome, 'undated');
  const wren_record = record('files/sprint-items/si_wren/artifacts/goals/goal_wren');
  assert.equal(wren_record.deadline, '2026-11-12');
  assert.equal(wren_record.outcome, 'miss');
  assert.equal(wren_record.why, 'why');
  assert(
    existsSync(
      join(root, 'files/sprint-items/si_wren/artifacts/goals/goal_wren/artifacts/report.html'),
    ),
  );
  assert(!existsSync(join(root, 'files/goals')));
});
