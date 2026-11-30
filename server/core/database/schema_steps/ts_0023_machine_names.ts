/**
 * Names that said "Mac" for any external machine now say what they mean.
 *
 * - The three executor tables and their indexes take `machine_` names. They hold rows for
 *   every external machine, Linux and macOS.
 * - A stored Ticket `locale` of `macos` meant "not the home" and becomes `external`. The
 *   request alias `macos` still names the original Mac, but nothing stores it any more.
 * - The `tickets_legacy_machine` trigger fired only on an inserted `macos`, which no
 *   writer produces now, so it goes.
 */
import type { SchemaStep } from './contracts.ts';

export const machine_names_step: SchemaStep = {
  revision: 'ts_0023_machine_names',
  previous_revision: 'ts_0022_cheap_readiness_scan',
  apply(tx) {
    tx.run('ALTER TABLE mac_executor_presence RENAME TO machine_presence');
    tx.run('ALTER TABLE mac_inbox_positions RENAME TO machine_inbox_positions');
    tx.run('ALTER TABLE mac_runs RENAME TO machine_runs');
    tx.run('DROP INDEX mac_runs_machine');
    tx.run('DROP INDEX mac_runs_machine_stopping');
    tx.run('DROP INDEX mac_runs_machine_unresolved');
    tx.run('CREATE INDEX machine_runs_machine ON machine_runs(machine_id,conversation_id)');
    tx.run(
      "CREATE INDEX machine_runs_machine_stopping ON machine_runs(machine_id,executor_incarnation,conversation_id) WHERE stop_state='stopping'",
    );
    tx.run(
      "CREATE INDEX machine_runs_machine_unresolved ON machine_runs(machine_id,conversation_id) WHERE stop_state<>'closed'",
    );
    tx.run("UPDATE tickets SET locale='external' WHERE locale='macos'");
    tx.run('DROP TRIGGER tickets_legacy_machine');
  },
};
