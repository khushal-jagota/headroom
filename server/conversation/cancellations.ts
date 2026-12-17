import { randomUUID } from 'node:crypto';
import type { Principal } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { TurnToken } from './backends/contracts.ts';

export type CancellationReason =
  | 'explicit_interrupt'
  | 'send_now'
  | 'held_prompt_promotion'
  | 'explicit_kill'
  | 'worker_restart'
  | 'conversation_reset'
  | 'ticket_deleted'
  | 'manager_deleted'
  | 'work_moved'
  | 'ticket_sent_back'
  | 'ticket_completed'
  | 'ticket_step_stopped'
  | 'conversation_start_cleanup'
  | 'conversation_save_failure'
  | 'failed_cancel_cleanup'
  | 'home_shutdown'
  | 'home_startup_cleanup';

export interface CancellationOrigin {
  readonly reason: CancellationReason;
  readonly principal?: Principal | null;
  readonly subsystem?: 'conversation_runtime' | 'worker_mover' | 'home_lifecycle' | 'executor';
}

export type CancellationOutcome = 'succeeded' | 'failed' | 'uncertain';
export type CancellationOperation = 'cancel' | 'stop' | 'withdraw' | 'detach';

export interface ExecutorCancellation {
  readonly command_id: string;
  readonly turn: TurnToken;
}

export interface CancellationAttempt {
  readonly id: string;
  readonly command: ExecutorCancellation | undefined;
}

export function record_cancellation(
  database: Pick<Database, 'write'>,
  turn: TurnToken,
  child: { child_id: string; executor_incarnation?: string } | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
  now: number,
): CancellationAttempt {
  const id = randomUUID();
  const command =
    child?.executor_incarnation !== undefined && (operation === 'cancel' || operation === 'stop')
      ? { command_id: id, turn }
      : undefined;
  database.write(
    (tx) => {
      const principal = origin.principal?.kind === 'unidentified' ? null : origin.principal;
      tx.run(
        `INSERT INTO conversation_turn_cancellations
        (id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
         operation, principal_kind, principal_id, subsystem, reason, requested_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          turn.conversation_id,
          turn.turn_number,
          child?.child_id ?? null,
          child?.executor_incarnation ?? null,
          command?.command_id ?? null,
          operation,
          principal?.kind ?? null,
          principal?.id ?? null,
          origin.subsystem ?? null,
          origin.reason,
          now,
        ],
      );
    },
    { changeSignal: 'silent' },
  );
  return { id, command };
}

export function finish_cancellation(
  database: Pick<Database, 'write'>,
  attempt: CancellationAttempt,
  outcome: CancellationOutcome,
  now: number,
): void {
  database.write(
    (tx) => {
      tx.run(
        'UPDATE conversation_turn_cancellations SET outcome=?, finished_at_ms=? WHERE id=? AND outcome IS NULL',
        [outcome, now, attempt.id],
      );
    },
    { changeSignal: 'silent' },
  );
}

/** The home mailbox keeps the durable result. The machine can compact its command body. */
export function read_cancellations(
  sql: ReadSql,
  conversation_id: string,
  limit: number,
  offset: number,
) {
  return sql.all<{
    id: string;
    conversation_id: string;
    turn_number: number | null;
    child_id: string | null;
    executor_incarnation: string | null;
    command_id: string | null;
    operation: CancellationOperation;
    principal_kind: Principal['kind'] | null;
    principal_id: string | null;
    subsystem: CancellationOrigin['subsystem'] | null;
    reason: CancellationReason | null;
    requested_at_ms: number;
    finished_at_ms: number | null;
    outcome: CancellationOutcome | 'pending';
  }>(
    `WITH attempts AS (
      SELECT id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
        operation, principal_kind, principal_id, subsystem, reason, requested_at_ms, finished_at_ms, outcome
      FROM conversation_turn_cancellations WHERE conversation_id=?
      UNION ALL
      SELECT command_id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
        'cancel', NULL, NULL, NULL, NULL, created_at_ms, NULL, NULL
      FROM executor_commands AS legacy
      WHERE conversation_id=? AND operation='cancel_running_turn'
        AND NOT EXISTS (SELECT 1 FROM conversation_turn_cancellations WHERE command_id=legacy.command_id)
    )
    SELECT a.id, a.conversation_id, a.turn_number, a.child_id, a.executor_incarnation, a.command_id,
      a.operation, a.principal_kind, a.principal_id, a.subsystem, a.reason, a.requested_at_ms,
      COALESCE(c.finished_at_ms, a.finished_at_ms) AS finished_at_ms,
      CASE
        WHEN c.state IN ('waiting', 'delivered') THEN 'pending'
        WHEN json_extract(c.outcome_json, '$.child_outcome.result.cancellation')='publication_failed' THEN 'failed'
        WHEN json_extract(c.outcome_json, '$.child_outcome.disposition')='succeeded' THEN 'succeeded'
        WHEN json_extract(c.outcome_json, '$.child_outcome.disposition')='refused' THEN 'failed'
        WHEN c.outcome_json IS NOT NULL THEN 'uncertain'
        ELSE COALESCE(a.outcome, 'uncertain')
      END AS outcome
    FROM attempts AS a
    LEFT JOIN executor_commands AS c ON c.command_id=a.command_id
      AND c.conversation_id=a.conversation_id AND c.executor_incarnation=a.executor_incarnation
      AND c.child_id=a.child_id AND c.turn_number IS a.turn_number
      AND c.operation=CASE a.operation WHEN 'cancel' THEN 'cancel_running_turn' ELSE a.operation END
    ORDER BY a.requested_at_ms DESC, a.id DESC LIMIT ? OFFSET ?`,
    [conversation_id, conversation_id, limit, offset],
  );
}
