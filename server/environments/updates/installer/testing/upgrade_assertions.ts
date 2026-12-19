import assert from 'node:assert/strict';
import { application_schema_seed } from '../../../../core/database/admission.ts';
import type { ReadSql, TransactionSql } from '../../../../core/database/contracts.ts';
import {
  SCHEMA_STEPS,
  select_schema_steps,
} from '../../../../core/database/schema_steps/contracts.ts';
import { read_dangerous_mode } from '../../../../dangerous_mode/data.ts';
import { HOME_MACHINE_ID } from '../../../../execution_identity.ts';
import { read_work_activity } from '../../../../measure_sources/work_activity.ts';

// Every new step supplies a starting state and a result to compare after the installer runs.
// Keep the checks after publication so older homes still exercise them.
type UpgradeAssertion = (tx: TransactionSql) => {
  read: (sql: ReadSql) => unknown;
  expected: unknown;
};

const assertions: Record<string, UpgradeAssertion> = {
  ts_20261221_ticket_sources(tx) {
    const manager = tx.get<{ id: string }>('SELECT id FROM managers')!;
    tx.run(
      `INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsible_manager_id,
      responsibility_revision,source_revision,created_at,updated_at)
      VALUES('plants','Plants','p','account','manager',?,3,5,1,1)`,
      [manager.id],
    );
    return {
      read: (sql) =>
        sql.get(`SELECT responsible_manager_id, responsible_ticket_id, responsibility_revision, source_revision
        FROM measure_sources WHERE id='plants'`),
      expected: {
        responsible_manager_id: 'm_garden',
        responsible_ticket_id: null,
        responsibility_revision: 3,
        source_revision: 5,
      },
    };
  },
  ts_20261222_work_turn_dates(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('c','codex','garden','full',1,'[["PLAN_ACTOR","chief"]]',1)`);
    tx.run(`INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
      VALUES('c',1,'agent_turn_started','{}',2)`);
    return {
      read: (sql) =>
        read_work_activity(sql, { start: 0, end: 86400, now: 20 }).days[0].projects.find(
          (p) => p.project_id === null,
        )?.agent_runs,
      expected: 1,
    };
  },
  ts_20261223_dangerous_mode(tx) {
    assert.equal(tx.get("SELECT 1 FROM sqlite_schema WHERE name='dangerous_mode'"), undefined);
    return { read: read_dangerous_mode, expected: { enabled: false, changed_at: null } };
  },
  ts_20261224_simulator_keys(tx) {
    tx.run(
      "INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES('lease',7,?)",
      [HOME_MACHINE_ID],
    );
    return {
      read: (sql) =>
        sql.get(
          "SELECT simulator_public_key FROM executor_incarnations WHERE executor_incarnation='lease'",
        ),
      expected: { simulator_public_key: null },
    };
  },
  ts_20261227_project_colour(tx) {
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('orchid','Orchid',2,2)");
    return {
      read: (sql) =>
        sql.all("SELECT id,name FROM projects WHERE id IN ('p','orchid') ORDER BY created_at"),
      expected: [
        { id: 'p', name: 'Garden' },
        { id: 'orchid', name: 'Orchid' },
      ],
    };
  },
  ts_20261231_ticket_finish(tx) {
    // Includes homes that run both date steps in the same installer transaction.
    const dated = tx.get("SELECT 1 FROM pragma_table_info('tickets') WHERE name='done_at'");
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      SELECT key,key,'codex',iif(key='bud','needs_brief','done'),'none','{}',1,30,
      '{"stages":[{"id":"last","gating_field":"report"},{"id":"done"}]}'
      FROM json_each('{"bud":0,"oak":0,"ash":0,"elm":0,"ivy":0,"pine":0,"reed":0}')`);
    if (dated) {
      tx.run("UPDATE tickets SET done_at=30 WHERE id IN ('oak','ash','elm','ivy','pine')");
      tx.run("UPDATE tickets SET done_at=12 WHERE id='reed'");
      tx.run("UPDATE tickets SET updated_at=40 WHERE id IN ('oak','ash')");
      tx.run(`INSERT INTO api_operations(ticket_id,operation_id,actor_kind,actor_id,command_json,receipt_json,created_at)
        VALUES('ash','finish','owner','owner','{}','{"outcome":"applied","transition":{"stage":"done"}}',10)`);
    }
    tx.run(`INSERT OR REPLACE INTO ticket_workspace_lifecycle(ticket_id,ended_at,deleted) VALUES
      ('bud',NULL,0),('oak',18,0),('ash',23,0),('elm',22,0),('ivy',45,0),('pine',27,0),('reed',25,0),('gone',16,1)`);
    tx.run(`INSERT INTO attention_approval_events(ticket_id,field,actor_kind,actor_id,method,occurred_at,destination_json)
      VALUES('ash','report','owner','owner','explicit_accept',9,'{}')`);
    const notices = tx.get(
      "SELECT 1 FROM sqlite_schema WHERE name='needs' AND sql LIKE '%completion_notice%'",
    );
    const attempts = tx.get("SELECT 1 FROM sqlite_schema WHERE name='ticket_step_attempts'");
    if (notices)
      tx.run(`INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,created_at,updated_at)
      VALUES('completion_notice:elm','completion_notice','elm','chief','chief','done',10,20)`);
    tx.run(
      `UPDATE tickets SET field_approvals='{"report":{"method":"auto_accept"}}' WHERE id='pine'`,
    );
    if (attempts)
      tx.run(`INSERT INTO ticket_step_attempts(ticket_id,stage,state,opened_at,updated_at)
      VALUES('pine','last','closed',5,11),('oak','last','closed',5,8)`);
    return {
      read: (sql) => ({
        times: sql.all(
          "SELECT id,done_at FROM tickets WHERE id IN ('bud','oak','ash','elm','ivy','pine','reed') ORDER BY id",
        ),
        deleted: sql.all('SELECT ticket_id FROM ticket_workspace_deletions'),
        obsolete: sql.all(
          "SELECT name FROM sqlite_schema WHERE name IN ('ticket_workspace_lifecycle','ticket_workspace_turn_ended','ticket_workspace_background_ended')",
        ),
      }),
      expected: {
        times: [
          { id: 'ash', done_at: dated ? 10 : 9 },
          { id: 'bud', done_at: null },
          { id: 'elm', done_at: notices ? 10 : 22 },
          { id: 'ivy', done_at: 30 },
          { id: 'oak', done_at: 18 },
          { id: 'pine', done_at: attempts ? 11 : 27 },
          { id: 'reed', done_at: dated ? 12 : 25 },
        ],
        deleted: [{ ticket_id: 'gone' }],
        obsolete: [],
      },
    };
  },
  ts_20261230_ticket_done_at(tx) {
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      VALUES ('rose','Rose','codex','done','none','{}',1,12,'{"stages":[{"gating_field":"report"},{"id":"done"}]}'),
             ('lily','Lily','codex','done','none','{}',2,13,'{"stages":[{"gating_field":"report"},{"id":"done"}]}'),
             ('fern','Fern','codex','needs_brief','none','{}',2,14,'{}')`);
    tx.run(`INSERT INTO attention_approval_events(ticket_id,field,actor_kind,actor_id,method,occurred_at,destination_json)
      VALUES ('rose','report','owner','owner','explicit_accept',9,'{}'),
             ('lily','brief','owner','owner','explicit_accept',5,'{}')`);
    return {
      read: (sql) =>
        sql.all(
          "SELECT title,stage,updated_at,done_at FROM tickets WHERE id IN ('rose','fern','lily') ORDER BY id",
        ),
      expected: [
        { title: 'Fern', stage: 'needs_brief', updated_at: 14, done_at: null },
        { title: 'Lily', stage: 'done', updated_at: 13, done_at: 13 },
        { title: 'Rose', stage: 'done', updated_at: 12, done_at: 9 },
      ],
    };
  },
  ts_20261229_manager_colour(tx) {
    // All pending steps share one before-image. Old homes predate the override column.
    const overrides = tx.get(
      "SELECT 1 FROM pragma_table_info('projects') WHERE name='colour_override'",
    );
    if (overrides) tx.run("UPDATE projects SET colour_override=16 WHERE id='p'");
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('z','Zinnia',3,3)");
    tx.run("UPDATE managers SET project_id='z' WHERE title='birch'");
    const defaults = tx.all<{ title: string; project_id: string }>(
      'SELECT title,project_id FROM managers ORDER BY title',
    );
    const order = tx.all<{ id: string }>('SELECT id FROM projects ORDER BY created_at,id');
    return {
      read: (sql) => ({
        managers: sql.all(
          'SELECT title,project_id,colour_default,colour FROM managers ORDER BY title',
        ),
        override: sql.get(
          "SELECT 1 FROM pragma_table_info('projects') WHERE name='colour_override'",
        ),
        chief: sql.get('SELECT 1 FROM chief_settings WHERE colour IS NOT NULL'),
      }),
      expected: {
        managers: defaults.map((row) => ({
          ...row,
          colour_default:
            'colour-' +
            (overrides && row.project_id === 'p'
              ? 3
              : order.findIndex((p) => p.id === row.project_id) + 1),
          colour: null,
        })),
        override: undefined,
        chief: undefined,
      },
    };
  },
  ts_20261228_manager_avatar(tx) {
    // Garden (created at 1) is already here. Birch and Meadow tie on time, so ID order decides.
    const prefix = tx.get("SELECT 1 FROM sqlite_schema WHERE name='manager_id_replacements'")
      ? 'm_'
      : 'si_';
    for (const [name, created_at] of [
      ['orchard', 3],
      ['meadow', 2],
      ['birch', 2],
    ] as const)
      tx.run(
        `INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at)
        VALUES(?,?,'p','codex','model',?,?)`,
        [prefix + name, name, created_at, created_at],
      );
    const manager = (id: string, character: string, eyes: string) => ({
      id,
      avatar_default_character: character,
      avatar_default_eyes: eyes,
      avatar_character: null,
      avatar_eyes: null,
    });
    return {
      read: (sql) => ({
        managers: sql.all(
          `SELECT id,avatar_default_character,avatar_default_eyes,avatar_character,avatar_eyes
          FROM managers ORDER BY created_at,id`,
        ),
        chief_choices: sql.get(
          'SELECT count(*) AS n FROM chief_settings WHERE avatar_character IS NOT NULL OR avatar_eyes IS NOT NULL',
        ),
      }),
      // The Chief's centurion and deadpan count as used, so no Manager starts with them.
      expected: {
        managers: [
          manager('m_garden', 'wizard', 'round'),
          manager('m_birch', 'toadstool', 'stern'),
          manager('m_meadow', 'racer', 'worried'),
          manager('m_orchard', 'diver', 'pips'),
        ],
        chief_choices: { n: 0 },
      },
    };
  },
  ts_20261226_conversation_facts(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at)
      VALUES('seedling','codex','garden','full',1,1)`);
    tx.run(
      `INSERT INTO conversation_events VALUES('seedling',1,'agent_turn_started','{"reason":"Grow"}',7)`,
    );
    return {
      read: (sql) => ({
        event: sql.get(
          "SELECT sequence,kind,payload FROM conversation_events WHERE conversation_id='seedling'",
        ),
        state: sql.all('SELECT * FROM conversation_fact_state'),
        turns: sql.all('SELECT * FROM conversation_fact_turns'),
        items: sql.all('SELECT * FROM conversation_fact_items'),
      }),
      expected: {
        event: { sequence: 1, kind: 'agent_turn_started', payload: '{"reason":"Grow"}' },
        state: [],
        turns: [],
        items: [],
      },
    };
  },
  ts_20261225_conversation_events(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,owner_read_through_sequence,created_at)
      VALUES('orchard','codex','garden','full',3,2,1)`);
    // Homes before ts_0013 acquired an empty receipt table during the upgrade.
    const has_receipts = tx.get("SELECT 1 FROM sqlite_schema WHERE name='owner_send_receipts'");
    if (has_receipts)
      tx.run(
        "INSERT INTO owner_send_receipts(owner_kind,owner_id,message_id,body_digest,conversation_id,response) VALUES('owner','owner','water','digest','orchard','{}')",
      );
    const payload = JSON.stringify({ tool_call_id: 'water', title: 'Water', tool_kind: 'execute' });
    tx.run("INSERT INTO conversation_events VALUES('orchard',3,'tool_call_started',?,5)", [
      payload,
    ]);
    tx.run("INSERT INTO conversation_expired_ranges VALUES('orchard',1,2,3,4,2)");
    tx.run(
      "INSERT INTO conversation_view_state(conversation_id,projection_version) VALUES('orchard',5)",
    );
    return {
      read: (sql) => ({
        receipt: sql.get(
          "SELECT message_id,body_digest,response FROM owner_send_receipts WHERE conversation_id='orchard'",
        ),
        views: sql.all("SELECT name FROM sqlite_schema WHERE name GLOB 'conversation_view_*'"),
        event: sql.get(
          "SELECT sequence,kind,payload,conversation_events.created_at,latest_sequence,owner_read_through_sequence FROM conversation_events JOIN conversations USING(conversation_id) WHERE conversation_id='orchard'",
        ),
        expired: sql.get(
          "SELECT first_sequence,last_sequence FROM conversation_expired_ranges WHERE conversation_id='orchard'",
        ),
      }),
      expected: {
        receipt: has_receipts
          ? { message_id: 'water', body_digest: 'digest', response: '{}' }
          : undefined,
        views: [],
        event: {
          sequence: 3,
          kind: 'tool_call_started',
          payload,
          created_at: 5,
          latest_sequence: 3,
          owner_read_through_sequence: 2,
        },
        expired: { first_sequence: 1, last_sequence: 2 },
      },
    };
  },
};

function pending(revision: string) {
  return select_schema_steps(SCHEMA_STEPS, revision, application_schema_seed.alembicRevision);
}

export function require_upgrade_assertions(main: string) {
  const missing = pending(main).filter((step) => !Object.hasOwn(assertions, step.revision));
  assert(
    !missing.length,
    'Add before-and-after checks in upgrade_assertions.ts for ' +
      missing.map((step) => step.revision).join(', '),
  );
}

export function prepare_assertions(tx: TransactionSql, revision: string) {
  const checks = pending(revision)
    .filter((step) => Object.hasOwn(assertions, step.revision))
    .map((step) => ({ revision: step.revision, check: assertions[step.revision](tx) }));
  return (sql: ReadSql) => {
    for (const { revision, check } of checks) {
      assert.deepEqual(check.read(sql), check.expected, revision);
    }
  };
}
