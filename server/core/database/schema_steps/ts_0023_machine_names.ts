/**
 * Names that said "Mac" for any external machine now say what they mean.
 *
 * - The three executor tables and their indexes take `machine_` names. They hold rows for
 *   every external machine, Linux and macOS.
 * - A stored Ticket `locale` of `macos` meant "not the home" and becomes `external`. The
 *   request alias `macos` still names the original Mac, but nothing stores it any more.
 * - The `tickets_legacy_machine` trigger fired only on an inserted `macos`, which no
 *   writer produces now, so it goes.
 * - Stall findings about an external machine change their kind and key from `mac_` to
 *   `machine_`. A lease finding's key ends in the wait key, which changes from `:mac` to
 *   `:machine`, also behind a `machine=<id>:` prefix.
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
    tx.run(
      "UPDATE stall_findings SET kind='machine_'||substr(kind,5),finding_key='machine_'||substr(finding_key,5) WHERE kind IN ('machine_items_not_moving','machine_command_unfetched','machine_stop_unproven','machine_replacement_pending','machine_turn_silent','machine_lease_failing','machine_item_still_saving','machine_cancel_retirement')",
    );
    tx.run(
      "UPDATE stall_findings SET finding_key=substr(finding_key,1,length(finding_key)-4)||':machine' WHERE kind='machine_lease_failing' AND finding_key LIKE '%:mac'",
    );
  },
};
