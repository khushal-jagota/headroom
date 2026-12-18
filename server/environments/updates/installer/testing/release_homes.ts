import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VideoUploadService } from '../../../../conversation/video_uploads/service.ts';
import { clear_abandoned_server_state } from '../../../../core/abandoned_state_cleanup.ts';
import { require_application_schema } from '../../../../core/database/admission.ts';
import type { ApplicationSchemaSeed } from '../../../../core/database/contracts.ts';
import { applySchemaSteps, createDatabase } from '../../../../core/database/index.ts';
import { PYTHON_BASELINE_SEED } from '../../../../core/database/schema_steps/baseline.ts';
import { SCHEMA_STEPS } from '../../../../core/database/schema_steps/contracts.ts';
import { seed_home_machine_row } from '../../../bootstrap.ts';
import { export_goal_files, remove_goal_files } from '../../retired_goal_files.ts';
import { prepare_assertions } from './upgrade_assertions.ts';
import { SEED_PATH } from '../../../release/migrations.ts';

// An installed home can lag behind main. Read each starting schema from main's first-parent
// history. For legacy folders, replay the steps up to the Manager preparation release below.
export function release_seeds(): ApplicationSchemaSeed[] {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
  const commits = git(
    'log',
    '--first-parent',
    '--format=%H',
    'origin/main',
    '--',
    ':/' + SEED_PATH,
  );
  assert(commits, 'The installer check needs the release history of origin/main');
  const seeds = new Map<string, ApplicationSchemaSeed>();
  for (const commit of commits.split('\n')) {
    const seed: ApplicationSchemaSeed = JSON.parse(git('show', commit + ':' + SEED_PATH));
    if (!seeds.has(seed.alembicRevision)) seeds.set(seed.alembicRevision, seed);
  }
  assert(
    seeds.size >= 17,
    `Expected at least 17 release schemas, found ${seeds.size}. Fetch the full history of main.`,
  );
  assert(seeds.has(manager_preparation), 'Missing the Manager preparation release');
  return [...seeds.values()];
}

export const manager_preparation = 'ts_20261217_manager_terms';
const manager_report = 'artifacts/report.txt';

// A home with old folders must install the preparation release before the Manager ID change.
// Check the intermediate schema against its release seed before the candidate takes over.
export function prepare_legacy_home(
  path: string,
  revision: string,
  preparation: ApplicationSchemaSeed,
) {
  const steps = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === manager_preparation) + 1,
  );
  if (!steps.some((step) => step.previous_revision === revision)) return revision;
  export_goal_files(path, '2026-12-12');
  applySchemaSteps(path, steps, {
    head_revision: preparation.alembicRevision,
    expected_statements: preparation.statements,
    baseline: PYTHON_BASELINE_SEED,
    refuse_pending: false,
  });
  remove_goal_files(path);
  return preparation.alembicRevision;
}

export function populate_home(path: string, revision: string, with_folders: boolean) {
  const data = dirname(path);
  const put = (name: string, contents: string) => {
    const file = join(data, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const db = createDatabase(path);
  try {
    const check = db.write((tx) => {
      seed_home_machine_row(tx);
      tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('p','Garden',1,1)");
      const has_manager_ids = tx.get(
        "SELECT 1 FROM sqlite_schema WHERE name='manager_id_replacements'",
      );
      const manager = has_manager_ids ? 'm_garden' : 'si_garden';
      tx.run(
        `INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at)
        VALUES(?,'Garden','p','codex','model',1,1)`,
        [manager],
      );
      if (with_folders) {
        const folder = has_manager_ids ? 'managers/m_garden' : 'sprint-items/si_garden';
        put('files/' + folder + '/' + manager_report, 'report');
        put(
          'files/' +
            (has_manager_ids ? '.manager-quarantine' : '.sprint-item-quarantine') +
            '/saved',
          'held',
        );
      }
      if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='goals'")) {
        tx.run(`INSERT INTO goals(id,project_id,title,why,kind,active,completed,page,revision,
          created_at,updated_at,employee_backend,employee_launch_model)
          VALUES('g','p','Harvest','Food','binary',1,0,'{"blocks":[]}',1,1,1,'codex','model')`);
        put('files/goals/g/artifacts/notes.txt', 'harvest');
      }
      tx.run(`INSERT INTO conversation_video_uploads(upload_id,destination_json,filename,byte_count,
        received_bytes,state,expires_at,stored_file_id) VALUES
        ('expired','{}','old.txt',3,3,'ready',10,'f_old'),
        ('current','{}','new.txt',3,3,'ready',30,'f_new')`);
      return prepare_assertions(tx, revision);
    });
    put('files/video-uploads/expired', 'old');
    put('files/video-uploads/current', 'new');
    put('executor-uploads/partial', 'partial');
    put('files/tickets/t_garden/artifacts/report.txt', 'ticket');
    return {
      goals: existsSync(join(data, 'files/goals')),
      manager: with_folders,
      check,
    };
  } finally {
    db.close();
  }
}

export function check_saved_files(path: string, goals: boolean, legacy: boolean) {
  const files = join(dirname(path), 'files');
  const read = (file: string) => readFileSync(join(files, file), 'utf8');
  assert.equal(read('video-uploads/current'), 'new');
  assert.equal(read('tickets/t_garden/artifacts/report.txt'), 'ticket');
  if (goals) {
    const archive = 'chief/artifacts/goals/g/';
    assert(!existsSync(join(files, 'goals')));
    assert.equal(read(archive + 'artifacts/notes.txt'), 'harvest');
    assert.equal(JSON.parse(read(archive + 'goal.json')).title, 'Harvest');
  }
  if (legacy) {
    assert.equal(read('sprint-items/si_garden/' + manager_report), 'report');
    assert.equal(read('.sprint-item-quarantine/saved'), 'held');
    assert(!existsSync(join(files, 'managers')));
    assert(!existsSync(join(files, '.manager-quarantine')));
  }
}

export async function check_upgraded_home(path: string, before: ReturnType<typeof populate_home>) {
  const data = dirname(path);
  const read = (file: string) => readFileSync(join(data, 'files', file), 'utf8');
  await clear_abandoned_server_state(path);
  require_application_schema(path);
  const db = createDatabase(path);
  try {
    new VideoUploadService(db, path, { now: () => 20 }).recover_and_cleanup();
    db.read((sql) => {
      assert.deepEqual(sql.all('SELECT * FROM pragma_foreign_key_check'), []);
      before.check(sql);
      assert.deepEqual(
        sql.all('SELECT upload_id,state FROM conversation_video_uploads ORDER BY upload_id'),
        [
          { upload_id: 'current', state: 'ready' },
          { upload_id: 'expired', state: 'cancelled' },
        ],
      );
    });
  } finally {
    db.close();
  }
  assert(!existsSync(join(data, 'executor-uploads')));
  assert(!existsSync(join(data, 'files/video-uploads/expired')));
  check_saved_files(path, before.goals, false);
  if (before.manager) {
    assert(!existsSync(join(data, 'files/sprint-items')), 'Old Manager folder still exists');
    assert(!existsSync(join(data, 'files/.sprint-item-quarantine')));
    assert.equal(read('managers/m_garden/' + manager_report), 'report');
    assert.equal(read('.manager-quarantine/saved'), 'held');
  }
}
