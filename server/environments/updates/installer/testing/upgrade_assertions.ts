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
