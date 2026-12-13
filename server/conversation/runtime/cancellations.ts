import { randomUUID } from 'node:crypto';
import type { BackendChild, TurnToken } from '../backends/contracts.ts';
import { record_cancellation, finish_cancellation } from '../cancellations.ts';
import type {
  CancellationAttempt,
  CancellationOrigin,
  CancellationOperation,
  CancellationOutcome,
} from '../cancellations.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { ConversationState } from './state.ts';

const local_children = new WeakMap<BackendChild, { child_id: string }>();

function child_reference(child: BackendChild | null) {
  if (child === null) return null;
  if (child.reference) return child.reference;
  let reference = local_children.get(child);
  if (!reference) {
    reference = { child_id: randomUUID() };
    local_children.set(child, reference);
  }
  return reference;
}

export function begin_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
): Promise<CancellationAttempt> {
  return host.persist(state, () => write_cancellation(host, turn, child, operation, origin));
}

function write_cancellation(
  host: SqliteProcessConversationSystem,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
): CancellationAttempt {
  return record_cancellation(
    host.options.store.start_admission_database,
    turn,
    child_reference(child),
    operation,
    origin,
    Math.floor(host.unix_time_now() * 1000),
  );
}

/** Shutdown and save-failure cleanup still own the process if SQLite cannot take writes. */
export function begin_cleanup_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
  operation: 'stop' | 'detach',
  origin: CancellationOrigin,
): CancellationAttempt | undefined {
  const turn = state.running_turn?.token ?? state.reserved_turn?.token;
  if (turn === undefined) return;
  try {
    return write_cancellation(host, turn, child, operation, origin);
  } catch (error) {
    console.error(
      `Could not record cancellation for conversation ${state.record.conversation_id}`,
      error,
    );
  }
}

export function settle_cleanup_cancellation(
  host: SqliteProcessConversationSystem,
  attempt: CancellationAttempt | undefined,
  outcome: CancellationOutcome,
): void {
  if (!attempt) return;
  try {
    settle_cancellation(host, attempt, outcome);
  } catch (error) {
    console.error(`Could not settle cancellation ${attempt.id}`, error);
  }
}

export function settle_cancellation(
  host: SqliteProcessConversationSystem,
  attempt: CancellationAttempt,
  outcome: CancellationOutcome,
): void {
  finish_cancellation(
    host.options.store.start_admission_database,
    attempt,
    outcome,
    Math.floor(host.unix_time_now() * 1000),
  );
}
