/**
 * The home's side of a command run. It records which machine each run went to, accepts that
 * machine's result once, and hands it to the receiver in the same transaction.
 */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { CommandRunEnded, CommandRunReceiver, CommandRunRequest } from './contracts.ts';
import { command_run_record_path } from './contracts.ts';
import { safe_component } from '../executor/files.ts';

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
