/**
 * The home's side of a command run. It records which machine each run went to, accepts that
 * machine's result once, and hands it to the receiver in the same transaction.
 */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  CommandRunCredentialRead,
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunReceiver,
  CommandRunRequest,
} from './contracts.ts';
import { command_run_record_path } from './contracts.ts';
import { safe_component } from '../executor/files.ts';
import type { CredentialResolver, CredentialSecret } from '../credentials/contracts.ts';
import * as credential_data from '../credentials/data.ts';
import { read_machine } from '../machines/data.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { is_running_command_attempt, read_open_attempt } from '../tickets/data/step_attempts.ts';
import { stage_definition } from '../tickets/logic/rules/stages.ts';

/** The home binds one receiver for every machine. */
export class CommandRunReceiverSlot {
  receiver: CommandRunReceiver | null = null;
  /** Throws `retry_later` while nothing takes results, so the machine keeps the result. */
  receive(tx: TransactionSql, result: CommandRunEnded): void {
    if (this.receiver === null)
      throw new PlannerError('retry_later', 'Nothing on the home takes command results yet.');
    this.receiver(tx, result);
  }
}
export interface CommandRunRow {
  readonly attempt_id: string;
  readonly ticket_id: string;
  readonly machine_id: string;
  readonly command_id: string;
  readonly ended_at_ms: number | null;
}
export function read_command_run(sql: ReadSql, attempt_id: string): CommandRunRow | null {
  return (
    sql.get<CommandRunRow>(
      'SELECT attempt_id,ticket_id,machine_id,command_id,ended_at_ms FROM command_runs WHERE attempt_id=?',
      [attempt_id],
    ) ?? null
  );
}
/** The Ticket's run that has not reported its end, if any. */
export function live_command_run(sql: ReadSql, ticket_id: string): CommandRunRow | null {
  return (
    sql.get<CommandRunRow>(
      'SELECT attempt_id,ticket_id,machine_id,command_id,ended_at_ms FROM command_runs WHERE ticket_id=? AND ended_at_ms IS NULL',
      [ticket_id],
    ) ?? null
  );
}
/** One run for each attempt. The mailbox command and this row commit together. */
export function record_command_run(
  tx: TransactionSql,
  request: CommandRunRequest,
  machine_id: string,
  command_id: string,
  now_ms: number,
): void {
  // Machine code names folders and streams after both, so it must never refuse them.
  safe_component(request.attempt_id);
  safe_component(request.ticket_id);
  if (read_command_run(tx, request.attempt_id) !== null)
    throw new PlannerError('already_running', 'This attempt already has a command run.', {
      attempt_id: request.attempt_id,
    });
  tx.run(
    'INSERT INTO command_runs(attempt_id,ticket_id,machine_id,command_id,sent_at_ms) VALUES(?,?,?,?,?)',
    [request.attempt_id, request.ticket_id, machine_id, command_id, now_ms],
  );
}
/**
 * Accepts a run's result from `machine_id`. The first result reaches the receiver. A repeat is
 * recorded as a repeat and reaches nobody.
 */
export function end_command_run(
  tx: TransactionSql,
  machine_id: string,
  result: CommandRunEnded,
  slot: CommandRunReceiverSlot,
): { readonly recorded: boolean } {
  const row = read_command_run(tx, result.attempt_id);
  if (row === null || row.machine_id !== machine_id || row.ticket_id !== result.ticket_id)
    throw new PlannerError('agent_forbidden', 'This machine did not receive that command run.', {
      attempt_id: result.attempt_id,
    });
  if (row.ended_at_ms !== null) return { recorded: false };
  tx.run('UPDATE command_runs SET ended_at_ms=?,result_json=? WHERE attempt_id=?', [
    result.ended_at_ms,
    JSON.stringify(result),
    result.attempt_id,
  ]);
  slot.receive(tx, result);
  return { recorded: true };
}
/** The result of a run that no machine process took, so the command never started. */
export function ended_before_start(
  row: CommandRunRow,
  ending: 'stopped' | 'interrupted',
  detail: string,
  now_ms: number,
): CommandRunEnded {
  return {
    attempt_id: row.attempt_id,
    ticket_id: row.ticket_id,
    ending,
    exit_status: null,
    output: null,
    output_too_large: false,
    checkout_changed: false,
    run_record: command_run_record_path(row.attempt_id),
    detail,
    started_at_ms: null,
    ended_at_ms: now_ms,
  };
}
/** The newest ended run of a Ticket's stage: the run whose output that stage last received. */
export function latest_ended_stage_run(
  sql: ReadSql,
  ticket_id: string,
  stage: string,
): CommandRunEnded | null {
  const row = sql.get<{ result_json: string }>(
    'SELECT r.result_json FROM command_runs r JOIN ticket_step_attempts a ON CAST(a.attempt_id AS TEXT)=r.attempt_id ' +
      'WHERE r.ticket_id=? AND a.ticket_id=? AND a.stage=? AND r.ended_at_ms IS NOT NULL ORDER BY a.attempt_id DESC LIMIT 1',
    [ticket_id, ticket_id, stage],
  );
  return row === undefined ? null : (JSON.parse(row.result_json) as CommandRunEnded);
}
/**
 * One credential value for a running command. The home serves a name only to the machine it sent
 * the run to, when that machine is the home's own, while the run's attempt is open, and when the
 * stage declares the name. A saved key never leaves the home: the machine check is where "send
 * declared keys to another machine for one run" would go.
 */
export function read_command_run_credential(
  sql: ReadSql,
  machine_id: string,
  read: CommandRunCredentialRead,
  resolver: (sql: ReadSql) => CredentialResolver,
): CommandRunCredentialValue {
  const forbidden = (message: string) =>
    new PlannerError('agent_forbidden', message, { attempt_id: read.attempt_id });
  const run = read_command_run(sql, read.attempt_id);
  if (run === null || run.machine_id !== machine_id || run.ticket_id !== read.ticket_id)
    throw forbidden('This machine did not receive that command run.');
  const machine = read_machine(sql, machine_id);
  if (!machine.is_home)
    throw forbidden(
      `Credentials stay on the home. This Ticket runs on "${machine.name}", so its commands cannot read "${read.name}".`,
    );
  const attempt_id = Number(read.attempt_id);
  const attempt = read_open_attempt(sql, read.ticket_id);
  if (
    run.ended_at_ms !== null ||
    attempt?.attempt_id !== attempt_id ||
    !is_running_command_attempt(sql, attempt_id)
  )
    throw forbidden(
      `Command run for attempt ${read.attempt_id} has ended, so it cannot read credentials.`,
    );
  const stage = stage_definition(read_ticket(sql, read.ticket_id).workflow, attempt.stage);
  if (!stage.command?.secret_names.includes(read.name))
    throw forbidden(
      `This command stage does not declare the credential "${read.name}". Add it to the stage's secret names.`,
    );
  const reference = { scheme: 'local', name: read.name } as const;
  if (credential_data.find_metadata(sql, reference) === null)
    throw new PlannerError(
      'validation',
      `No credential is named "${read.name}". Ask the owner to save it.`,
    );
  return {
    value: credential_value(read.name, resolver(sql).resolve(reference).secret, read.field),
  };
}
/** Each read returns one value. A key with several values needs the field that names one. */
function credential_value(name: string, secret: CredentialSecret, field: string | null): string {
  const values: Record<string, string> =
    secret.kind === 'bearer'
      ? { token: secret.token }
      : secret.kind === 'header'
        ? { value: secret.value }
        : secret.kind === 'basic'
          ? { username: secret.username, password: secret.password }
          : secret.fields;
  const names = Object.keys(values);
  if (field === null) {
    if (names.length === 1) return values[names[0]!]!;
    throw new PlannerError(
      'validation',
      `The credential "${name}" holds several values. Name one with --field: ${names.join(', ')}.`,
    );
  }
  if (!Object.hasOwn(values, field))
    throw new PlannerError(
      'validation',
      `The credential "${name}" has no field "${field}". Its fields are: ${names.join(', ')}.`,
    );
  return values[field]!;
}
