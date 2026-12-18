import { HOME_MACHINE_ID } from '../execution_identity.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { mkdtempSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach } from 'vitest';
import {
  createDatabase,
  createDatabaseFromSeed,
  type ApplicationSchemaSeed,
  type Database,
  type ReadSql,
  type TransactionSql,
} from '../core/database/index.ts';
import { seed_home_machine_row } from '../environments/bootstrap.ts';
import { seed_original_mac_rows } from '../machines/testing/original_mac.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import { load_worker_runtime_definitions } from '../worker_types/configuration.ts';
import { seed_packaged_skills } from '../skills/data.ts';
import { seed_shipped_worker_types, seed_chief_settings } from '../worker_types/shipped.ts';
import { OWNER, type Principal } from '../core/contracts.ts';
import * as data from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Ticket, TicketEdit } from '../tickets/contracts.ts';
const root = mkdtempSync(join(tmpdir(), 'panels-ticket-rules-'));
const seed = join(root, 'seed.sqlite');
// Seed directly from the generated schema statements. This proves
// rule writers on the current schema, but does not exercise migration/bootstrap.
const schema = JSON.parse(
  readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
) as ApplicationSchemaSeed;
createDatabaseFromSeed(seed, schema, (tx) => {
  tx.run('INSERT OR IGNORE INTO attention_history_metadata(singleton,started_at) VALUES (1,0)');
  tx.run(
    "INSERT INTO projects (id,name,created_at,updated_at) VALUES ('project_other','Other',0,0),('project_vylo','Vylo',0,0)",
  );
  seed_home_machine_row(tx);
  seed_machine_lease(tx, HOME_MACHINE_ID);
  seed_original_mac_rows(tx);
  seed_packaged_skills(tx);
  seed_shipped_worker_types(tx);
  seed_chief_settings(tx);
}).close();
afterAll(() => rmSync(root, { recursive: true, force: true }));
const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const databasePaths = new WeakMap<Database, string>();

export function fixture_path(database: Database): string {
  const path = databasePaths.get(database);
  if (path === undefined) throw new Error('database does not belong to the Ticket fixture');
  return path;
}

let serial = 0;
export function fixture(options: Parameters<typeof createDatabase>[1] = {}): Database {
  const path = join(root, `test-${serial++}.sqlite`);
  copyFileSync(seed, path);
  const db = createDatabase(path, options);
  db.read(load_worker_runtime_definitions);
  databases.push(db);
  databasePaths.set(db, path);
  return db;
}
export const now = 1783166400;
export const worker = (id: string): Principal => ({ kind: 'ticket', id });
export function create(
  db: Database,
  o: Partial<data.CreationOptions> & { settle_kickoff?: boolean } = {},
): Ticket {
  const { settle_kickoff = true, ...overrides } = o;
  let t = db.write((tx) =>
    apply(tx, 'create', {
      title: 'Test ticket',
      worker_type: 'coding',
      brief: 'Agreed brief.',
      principal: OWNER,
      now,
      title_max_chars: 200,
      ...overrides,
    }),
  );
  if (settle_kickoff) t = accept(db, t, 'brief');
  return t;
}
export function read(db: Database, id: string): Ticket {
  return db.read((sql) => data.read_ticket(sql, id));
}
export function edit(
  db: Database,
  t: Ticket,
  edit: TicketEdit,
  principal: Principal = OWNER,
  time = now,
): Ticket {
  return db.write((tx) =>
    apply(tx, 'edit', t.id, {
      edit,
      title_max_chars: 200,
      principal,
      now: time,
    }),
  );
}
export function propose(db: Database, t: Ticket, body: string, time = now): Ticket {
  return db.write(
    (tx) => apply(tx, 'propose', t.id, { body, principal: worker(t.id), now: time }).ticket,
  );
}
export function accept(
  db: Database,
  t: Ticket,
  field: string,
  next_ceiling: string | null = 'none',
  next_holder: Principal = OWNER,
  time = now,
): Ticket {
  return db.write((tx) => {
    const proposal_id = data.read_ticket(tx, t.id).proposal_id;
    const { receipt } = apply(
      tx,
      'decide',
      t.id,
      `test:${t.id}:${proposal_id}:approve`,
      { decision: 'approve', field, proposal_id, next_ceiling, next_holder },
      OWNER,
      time,
    );
    if (receipt?.error)
      throw new PlannerError(receipt.error.code, receipt.error.message, receipt.error.detail);
    return data.read_ticket(tx, t.id);
  });
}
export function advance(db: Database, t: Ticket, new_stage = 'done'): Ticket {
  const review_ceiling = t.workflow.stages.filter((stage) => !stage.is_terminal).at(-1)!.id;
  t = edit(db, t, { ceiling: review_ceiling });
  while (t.stage !== new_stage) {
    if (t.pending_proposal)
      t = accept(
        db,
        t,
        t.pending_proposal.field,
        t.stage === review_ceiling ? null : review_ceiling,
      );
    else t = propose(db, t, 'Advance');
  }
  return t;
}
export function row(db: Database, id: string): unknown {
  return db.read((sql) => sql.get('SELECT * FROM tickets WHERE id=?', [id]));
}
export function dump(db: Database): unknown {
  // Compare application rows. Virtual tables and their shadow tables are derived storage.
  return db.read((sql) =>
    sql
      .all<{ name: string; wr: number }>(
        "SELECT name,wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .map(({ name, wr }) => {
        // WITHOUT ROWID tables use the declared primary key for stable row order.
        const order = wr
          ? sql
              .all<{ name: string }>(
                'SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk',
                [name],
              )
              .map((column) => `"${column.name.replaceAll('"', '""')}"`)
              .join(',')
          : 'rowid';
        return [name, sql.all(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY ${order}`)];
      }),
  );
}
export function manager(db: Database, title: string): string {
  const id = `si_test_${serial++}`;
  db.write((tx) =>
    tx.run(
      "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES (?,?,'project_vylo','codex','gpt-6.1-sol',?,?)",
      [id, title, now, now],
    ),
  );
  return id;
}
/** Start the queued Step Attempt of a Worker-owned stage, as a test setup step. */
export function start_step(db: Database, id: string, time = now): Ticket | null {
  return db.write(
    (tx) =>
      apply(tx, 'start_step', id, {
        now: time,
        readiness_check: (_sql: ReadSql, t: Ticket) =>
          !t.is_backlogged &&
          t.ticket_status === 'empty' &&
          !t.workflow.stages.find((s) => s.id === t.stage)!.is_terminal &&
          t.workflow.stages.find((s) => s.id === t.stage)!.ownership_mode === 'worker',
      })?.ticket ?? null,
  );
}
/** Queue the step again, as a test setup step. False when the open attempt changed. */
export function requeue_step(db: Database, id: string, expected: Ticket, time = now): boolean {
  return db.write((tx) => {
    const current = data.read_ticket(tx, id);
    if (
      current.step_attempt?.attempt_id !== expected.step_attempt?.attempt_id ||
      current.step_attempt?.state !== expected.step_attempt?.state
    )
      return false;
    apply(tx, 'worker_restarted', id, { killed_conversation_id: null, now: time });
    return true;
  });
}
/** Put the open attempt into the error state, as a test setup step. */
export function fail_step(db: Database, id: string, reason: string, time = now): void {
  db.write((tx) =>
    apply(tx, 'step_failed', id, step_attempts.expected_open_attempt(tx, id), reason, time),
  );
}
