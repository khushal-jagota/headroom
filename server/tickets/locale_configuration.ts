import type { ReadSql } from '../core/database/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID, supports_executor_versions } from '../execution_identity.ts';
import { read_machine } from '../machines/data.ts';
import { judge_presence } from '../executor/logic/presence.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import type { ExecutorRefusal } from '../executor/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { PlannerError } from '../core/contracts.ts';
import { MACHINE_UNAVAILABLE } from '../conversation/contracts.ts';
export function machine_is_present(sql: ReadSql, now_ms: number, machine_id: string): boolean {
  return judge_presence(read_presence(sql, machine_id), now_ms).presence === 'present';
}
function render_refusal(name: string, refusal: ExecutorRefusal): string {
  const server = refusal.server_identity;
  const server_text = `server ${server.application_revision} (protocol ${server.protocol_version}, outbox ${server.spool_format_version})`;
  const peer = refusal.peer_identity;
  if (peer === null) {
    return (
      `${name} ${refusal.reason}: it runs the old WebSocket transport; ${server_text}. ` +
      'Last contact confirmed a version mismatch.'
    );
  }
  return (
    `${name} ${refusal.reason}: ${name} ${peer.application_revision} ` +
    `(protocol ${peer.protocol_version}, outbox ${peer.spool_format_version}); ` +
    `${server_text}. Last contact confirmed a version mismatch.`
  );
}

export function can_execute_machine(machine_id: string, connection: ReadSql): boolean {
  const record = read_presence(connection, machine_id);
  return (
    record !== null &&
    record.executor_incarnation !== null &&
    record.identity !== null &&
    record.refusal === null &&
    supports_executor_versions(
      record.identity.protocol_version,
      record.identity.spool_format_version,
    )
  );
}

/**
 * A machine that can never lease again under current records: it holds no credential, and
 * it is neither the home machine, which enrolls at install, nor the original Mac with its
 * legacy authority still open. A replaced credential is not this: its join is pending.
 */
export function machine_can_never_join(machine_id: string, sql: ReadSql): boolean {
  if (machine_id === HOME_MACHINE_ID) return false;
  const row = sql.get<{ credential_sha256: string | null; legacy_closed_at_ms: number | null }>(
    'SELECT credential_sha256,legacy_closed_at_ms FROM machine_executor_credentials WHERE machine_id=?',
    [machine_id],
  );
  if (!row) return true;
  if (row.credential_sha256 !== null) return false;
  return machine_id !== ORIGINAL_MAC_MACHINE_ID || row.legacy_closed_at_ms !== null;
}

/** The terminal refusal for a machine that can never join, or null while it still can. */
export function machine_never_joins_refusal(
  machine_id: string,
  sql: ReadSql,
  detail: Record<string, unknown>,
): PlannerError | null {
  if (!machine_can_never_join(machine_id, sql)) return null;
  return new PlannerError(
    MACHINE_UNAVAILABLE,
    `${read_machine(sql, machine_id).name} can no longer join: it has no machine credential. Replace its credential and run the join command to use it again.`,
    { ...detail, machine_id },
  );
}

/** Why the machine cannot run work now, naming it: its version refusal, or a wait for it. */
export function machine_unavailable_reason(machine_id: string, connection: ReadSql): string {
  const name = read_machine(connection, machine_id).name;
  const refusal = read_presence(connection, machine_id)?.refusal;
  return refusal ? render_refusal(name, refusal) : `Waiting for ${name}`;
}
/** The machine's code runs command stages. Machine code from before command runs says nothing. */
export function machine_runs_commands(sql: ReadSql, machine_id: string): boolean {
  return read_presence(sql, machine_id)?.lease?.command_runs === true;
}
