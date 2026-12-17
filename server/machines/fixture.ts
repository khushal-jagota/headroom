/** Synthetic machine reports for fictional workspaces and tests. */
import type { TransactionSql } from '../core/database/contracts.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import type { WireValue } from '../executor/contracts.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';

export function machine_lease_request(): WireValue<'LeaseRequest'> {
  return {
    identity: {
      protocol_version: PROTOCOL_VERSION,
      spool_format_version: SPOOL_FORMAT_VERSION,
      application_revision: 'fixture',
      executor_incarnation: '11111111-1111-4111-8111-111111111111',
      supports_work_moves: true,
    },
    process_id: 42,
    mac_wall_clock_ms: 100,
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    going_to_sleep: false,
    driver_kinds: BUILT_IN_MANIFESTS.map((driver) => driver.driver_kind),
    cleanup_uncertainties: [],
    legacy_cleanup_notice: null,
  };
}

/** A time beyond any test clock keeps the machine present. Use zero for an away machine. */
export function seed_machine_lease(
  tx: TransactionSql,
  machine_id: string,
  last_lease_at_ms = Number.MAX_SAFE_INTEGER,
): void {
  const lease = machine_lease_request();
  const identity = lease.identity;
  tx.run(
    'INSERT INTO machine_presence(machine_id,executor_incarnation,identity_json,lease_json,last_lease_at_ms) VALUES(?,?,?,?,?) ON CONFLICT(machine_id) DO NOTHING',
    [
      machine_id,
      identity.executor_incarnation,
      JSON.stringify(identity),
      JSON.stringify(lease),
      last_lease_at_ms,
    ],
  );
}
