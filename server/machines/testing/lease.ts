/** A synthetic lease for an explicit destination, through the ordinary presence record. */
import type { TransactionSql } from '../../core/database/contracts.ts';
import { PROTOCOL_VERSION } from '../../execution_configuration.ts';
import { native_wire_fixtures } from '../../executor/testing/native_protocol_fixtures.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';

/** A current lease request that a present machine would send. */
export function machine_lease_request() {
  const fixture = native_wire_fixtures().LeaseRequest;
  const identity = {
    ...fixture.identity,
    protocol_version: PROTOCOL_VERSION,
    supports_work_moves: true,
  };
  const lease = {
    ...fixture,
    identity,
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    working_turns: [],
    going_to_sleep: false,
    driver_kinds: BUILT_IN_MANIFESTS.map((driver) => driver.driver_kind),
    cleanup_uncertainties: [],
    legacy_cleanup_notice: null,
    command_runs: true,
  };
  return lease;
}

export function seed_machine_lease(tx: TransactionSql, machine_id: string): void {
  const lease = machine_lease_request();
  const identity = lease.identity;
  // A lease time beyond any test clock keeps the machine present for the whole test.
  tx.run(
    'INSERT INTO machine_presence(machine_id,executor_incarnation,identity_json,lease_json,last_lease_at_ms) VALUES(?,?,?,?,?) ON CONFLICT(machine_id) DO NOTHING',
    [
      machine_id,
      identity.executor_incarnation,
      JSON.stringify(identity),
      JSON.stringify(lease),
      Number.MAX_SAFE_INTEGER,
    ],
  );
}
