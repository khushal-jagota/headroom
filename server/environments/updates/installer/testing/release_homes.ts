import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VideoUploadService } from '../../../../conversation/video_uploads/service.ts';
import { clear_abandoned_server_state } from '../../../../core/abandoned_state_cleanup.ts';
import { require_application_schema } from '../../../../core/database/admission.ts';
import type { ApplicationSchemaSeed } from '../../../../core/database/contracts.ts';
import { read_dangerous_mode } from '../../../../dangerous_mode/data.ts';
import { createDatabase } from '../../../../core/database/index.ts';
import { SEED_PATH } from '../../../release/migrations.ts';

// A published update can wait uninstalled. Use the actual seeds on main's first-parent
// history, never a schema reconstructed with the candidate's copy of the old steps.
export function release_seeds(): ApplicationSchemaSeed[] {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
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
    seeds.has(manager_preparation),
    'Fetch the full main history for the Manager rollback check',
  );
  return [...seeds.values()];
}

export const manager_preparation = 'ts_20261217_manager_terms';
export const manager_report = 'artifacts/report.txt';

export function populate_home(path: string, revision: string) {
  const data = dirname(path);
  const put = (name: string, contents: string) => {
    const file = join(data, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const db = createDatabase(path);
  try {
    db.write((tx) => {
      tx.run(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('home','Home','server','jade',1)",
      );
      tx.run(
        "INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES('lease',7,'home')",
      );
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
      tx.run(
        `INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsible_manager_id,
        responsibility_revision,source_revision,created_at,updated_at)
        VALUES('plants','Plants','p','account','manager',?,3,5,1,1)`,
        [manager],
      );
      // Only the preparation release can hand the installer a legacy Manager folder.
      if (revision === manager_preparation)
        put('files/sprint-items/si_garden/' + manager_report, 'report');
      if (has_manager_ids) put('files/managers/m_garden/' + manager_report, 'report');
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
    });
  } finally {
    db.close();
  }
  put('files/video-uploads/expired', 'old');
  put('files/video-uploads/current', 'new');
  put('executor-uploads/partial', 'partial');
  put('files/tickets/t_garden/artifacts/report.txt', 'ticket');
  return {
    goals: existsSync(join(data, 'files/goals')),
    manager:
      existsSync(join(data, 'files/sprint-items')) || existsSync(join(data, 'files/managers')),
  };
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
      assert.deepEqual(read_dangerous_mode(sql), { enabled: false, changed_at: null });
      assert.deepEqual(
        sql.get(`SELECT responsible_manager_id, responsibility_revision, source_revision
        FROM measure_sources WHERE id='plants'`),
        { responsible_manager_id: 'm_garden', responsibility_revision: 3, source_revision: 5 },
      );
      assert.deepEqual(
        sql.get(
          "SELECT simulator_public_key FROM executor_incarnations WHERE executor_incarnation='lease'",
        ),
        { simulator_public_key: null },
      );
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
  assert.equal(read('video-uploads/current'), 'new');
  assert.equal(read('tickets/t_garden/artifacts/report.txt'), 'ticket');
  if (before.manager) {
    assert(!existsSync(join(data, 'files/sprint-items')), 'Old Manager folder still exists');
    assert.equal(read('managers/m_garden/' + manager_report), 'report');
  }
  if (before.goals) {
    assert(!existsSync(join(data, 'files/goals')));
    assert.equal(read('chief/artifacts/goals/g/artifacts/notes.txt'), 'harvest');
    assert.equal(JSON.parse(read('chief/artifacts/goals/g/goal.json')).title, 'Harvest');
  }
}
