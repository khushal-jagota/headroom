import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { expect, it } from 'vitest';
import { createDatabaseFromSeed, applySchemaSteps } from '../index.ts';
import { application_schema_seed } from '../admission.ts';
import { SCHEMA_STEPS } from './contracts.ts';
import { PYTHON_BASELINE_SEED } from './baseline.ts';
import { MANAGER_IDS_REVISION } from './ts_20261218_manager_ids.ts';

it('rekeys canonical Manager references and preserves conversation custody and replay input', () => {
  const root = mkdtempSync(join(tmpdir(), 'manager-ids-'));
  const path = join(root, 'panels.db');
  // Every step before this one, so later steps can follow it.
  const prepared = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === MANAGER_IDS_REVISION),
  );
  const old = 'si_existing';
  const next = 'm_existing';
  const identity = JSON.stringify([
    ['PLAN_ACTOR', 'manager'],
    ['PLAN_MANAGER_ID', old],
  ]);
  const authored = 'The old ID was si_existing. See /files/sprint-items/si_existing/one.md.';
  const sender = { kind: 'manager', id: old };
  const page =
    '{"text":"[file](/files/sprint-items/si_existing/one.md) ' +
    '[other](https://other.invalid/files/sprint-items/si_existing/one.md) ' +
    '[preview](/#/preview?source=sprint-item&item=si_existing&path=one.md)","exact":9007199254740993}';
  try {
    createDatabaseFromSeed(path, PYTHON_BASELINE_SEED, () => {}).close();
    applySchemaSteps(path, prepared, {
      head_revision: prepared.at(-1)!.revision,
      expected_statements: null,
      refuse_pending: false,
      baseline: PYTHON_BASELINE_SEED,
    });
    let sqlite = new BetterSqlite3(path);
    try {
      sqlite.exec(`
        INSERT INTO projects(id,name,created_at,updated_at) VALUES('project','Project',1,1);
        INSERT INTO machines VALUES ('fixture','Home','server','cyan',1);
        INSERT INTO agents VALUES ('manager_si_existing','context', 'fixture');
        INSERT INTO server_link VALUES (1,'fixture',1,'https://home.invalid','active');
        INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,created_at,updated_at)
          VALUES('review_notice:t_sample:brief:manager:si_existing','review_notice','t_sample','manager','si_existing','open',1,1);
      `);
      sqlite
        .prepare(
          `INSERT INTO managers(id,title,project_id,manager_backend,manager_model,manager_reasoning_effort,created_at,updated_at,settled,page)
        VALUES(?, 'Manager','project','codex','gpt-6.1-sol','high',1,1,1,?)`,
        )
        .run(old, page);
      sqlite.exec(`
        INSERT INTO measure_sources
          (id,name,project_id,account,responsible_kind,responsible_manager_id,responsibility_revision,
          source_revision, active_script,active_script_revision,active_script_sha256,
          active_script_author_kind,active_script_author_id,active_script_created_at,created_at,updated_at)
          VALUES('source','Source','project','account','manager','si_existing',1,1,
          'script',1,'sha','manager','si_existing',1,1,1);
      `);
      sqlite
        .prepare(
          `INSERT INTO conversations
        (conversation_id,backend_key,workspace_folder,identity_environment_variables,
          access,vendor_session_cursor,created_at,machine_id)
        VALUES ('context','codex','/fixture/files/sprint-items/si_existing',?,'full','original-session',1,'fixture')`,
        )
        .run(identity);
      sqlite
        .prepare(
          `INSERT INTO tickets
        (id,title,employee_backend,ceiling,field_values,workflow_json,manager_id,manager_kind,
         ceiling_holder,created_at,updated_at,machine_id)
        VALUES ('t_sample','Ticket','codex','needs_brief','{}','{}',?,'manager',?,1,1,'fixture')`,
        )
        .run(old, JSON.stringify(sender));
      sqlite
        .prepare("INSERT INTO conversation_events VALUES ('context',1,'prompt',?,1)")
        .run(JSON.stringify({ sender, text: authored }));
      sqlite
        .prepare(
          `INSERT INTO agent_message_acceptances VALUES
        ('submission','fixture','sender','context','manager',?,1,1,0,?)`,
        )
        .run(
          old,
          JSON.stringify({
            source: sender,
            recipient: sender,
            envelope: { target: sender, text: authored },
          }),
        );
      sqlite
        .prepare(
          `INSERT INTO ticket_artifact_links VALUES
        ('t_sample','brief',0,?, ?,NULL,'one','','md')`,
        )
        .run('/files/sprint-items/si_existing/one.md', '/files/managers/si_existing/one.md');
    } finally {
      sqlite.close();
    }

    applySchemaSteps(path, SCHEMA_STEPS, {
      head_revision: application_schema_seed.alembicRevision,
      expected_statements: application_schema_seed.statements,
      refuse_pending: false,
      baseline: PYTHON_BASELINE_SEED,
    });
    sqlite = new BetterSqlite3(path, { readonly: true });
    try {
      const row = (sql: string) => sqlite.prepare(sql).get();
      const scalar = (sql: string) => sqlite.prepare(sql).pluck().get();
      expect(row('SELECT * FROM manager_id_replacements')).toEqual({
        legacy_id: old,
        manager_id: next,
      });
      expect(row('SELECT id,settled FROM managers')).toEqual({ id: next, settled: 1 });
      expect(scalar('SELECT agent_key FROM agents')).toBe('manager_m_existing');
      expect(scalar('SELECT owner_id FROM conversation_history_catalog')).toBe(next);
      expect(
        row(
          "SELECT vendor_session_cursor,workspace_folder FROM conversations WHERE conversation_id='context'",
        ),
      ).toEqual({
        vendor_session_cursor: 'original-session',
        workspace_folder: '/fixture/files/managers/m_existing',
      });
      expect(
        row("SELECT manager_id,json_extract(ceiling_holder,'$.id') AS holder FROM tickets"),
      ).toEqual({ manager_id: next, holder: next });
      expect(
        row('SELECT responsible_manager_id,active_script_author_id FROM measure_sources'),
      ).toEqual({ responsible_manager_id: next, active_script_author_id: next });
      expect(scalar('SELECT need_key FROM needs')).toBe(
        'review_notice:t_sample:brief:manager:m_existing',
      );
      expect(
        JSON.parse(String(scalar('SELECT payload FROM conversation_events WHERE sequence=1'))),
      ).toEqual({ sender: { kind: 'manager', id: next }, text: authored });
      expect(
        JSON.parse(String(scalar('SELECT record_json FROM agent_message_acceptances'))),
      ).toEqual({
        source: { kind: 'manager', id: next },
        recipient: { kind: 'manager', id: next },
        envelope: { target: sender, text: authored },
      });
      const stored = String(scalar('SELECT page FROM managers'));
      expect(stored).toContain('[file](/files/managers/m_existing/one.md)');
      expect(stored).toContain(
        '[other](https://other.invalid/files/sprint-items/si_existing/one.md)',
      );
      expect(stored).toContain('source=manager&path=one.md&manager=m_existing');
      expect(stored).toContain('"exact":9007199254740993');
      expect(row('SELECT href,target FROM ticket_artifact_links')).toEqual({
        href: '/files/managers/m_existing/one.md',
        target: '/files/managers/m_existing/one.md',
      });
      expect(sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
