/**
 * The agent runner's reports on a Ticket's turns. The conversation record calls this in every
 * write that changes a conversation's turn facts, including its startup reconciliation. For a
 * Ticket's conversation, the latest turn's state goes to the Ticket's open attempt through
 * `apply()`, stamped with that attempt. The writers ignore a report the attempt has moved past, so
 * a repeated or late report changes nothing.
 *
 * A turn belongs to the attempt only once the attempt's opener has reached the conversation. A
 * turn that started ahead of the opener, such as a person's message, leaves the attempt alone.
 * The opener's own turn, the live turn that takes it as a steer, and any later turn follow it.
 *
 * A compaction of the working context during the attempt's turn is `conversation_compacted`.
 *
 * A turn that ends `interrupted` or `unavailable` after a stop that someone asked for leaves the
 * attempt waiting, as a turn that ended without a proposal does. A turn cut off any other way,
 * or proven stopped when the server starts (`unavailable`), is an interruption: the core's
 * recovery rule decides.
 *
 * The record knows turns, not Tickets: the server injects this function when it composes the
 * record, so conversation code never imports Ticket code.
 */
import type { TransactionSql } from '../core/database/contracts.ts';
import type { LifecycleTransition } from '../conversation/record/lifecycle.ts';
import { PROMPT_OUTCOMES } from '../conversation/record/data/sender.ts';
import { is_paired_stage } from './data/step_attempts.ts';
import { apply } from './core/apply.ts';
import { record_resume_attempt } from '../conversation/deploy_interruptions/resume_attempt.ts';

interface OpenAttempt {
  readonly ticket_id: string;
  readonly attempt_id: number;
  readonly state: 'active' | 'waiting';
  readonly turn_number: number | null;
  readonly opener_message_id: string | null;
}

/** Only a Worker can follow the turn. Match the sender index, then require actual delivery. */
function opener_reached(
  tx: TransactionSql,
  conversation_id: string,
  attempt: OpenAttempt,
): boolean {
  return (
    attempt.opener_message_id !== null &&
    !is_paired_stage(tx, attempt.ticket_id) &&
    tx.get(
      `SELECT 1 FROM conversation_events WHERE conversation_id=? AND ${PROMPT_OUTCOMES} AND kind='prompt' AND json_extract(payload,'$.sender_message_id')=?`,
      [conversation_id, attempt.opener_message_id],
    ) !== undefined
  );
}

/** Someone asked the turn to stop: a cancel of that turn is on record. */
function stop_was_asked(transition: LifecycleTransition, turn_number: number): boolean {
  return transition.facts.some(
    (fact) =>
      fact.kind === 'attempt' && fact.operation === 'cancel' && fact.turn_number === turn_number,
  );
}

/** The working-turn compaction that this write recorded, if it recorded one. */
function compacted_in(tx: TransactionSql, transition: LifecycleTransition): number | null {
  const sequence = tx.get<{ sequence: number }>(
    'SELECT working_turn_compacted_through_sequence AS sequence FROM conversations WHERE conversation_id=?',
    [transition.conversation_id],
  )?.sequence;
  return sequence !== undefined && transition.receipt_sequences.includes(Number(sequence))
    ? Number(sequence)
    : null;
}

/** The reason a failed turn gives: the error summary of its ending. */
function failure_reason(tx: TransactionSql, conversation_id: string): string {
  const row = tx.get<{ summary: string | null }>(
    "SELECT json_extract(payload,'$.error_summary') AS summary FROM conversation_events WHERE conversation_id=? AND kind='turn_ended' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  return `the turn failed: ${row?.summary ?? 'no reason given'}`;
}

export function report_ticket_turns(
  tx: TransactionSql,
  transition: LifecycleTransition,
  now: number,
): void {
  let turn: LifecycleTransition['facts'][number] | undefined;
  for (const fact of transition.facts)
    if (fact.kind === 'turn' && (turn === undefined || fact.turn_number > turn.turn_number))
      turn = fact;
  const steer = transition.facts.find(
    (fact) => fact.kind === 'attempt' && fact.operation === 'steer' && fact.status === 'injected',
  );
  if (turn === undefined && steer === undefined) return;
  // Match ticket_step_attempts_open before selecting the two states that accept reports.
  const attempt = tx.get<OpenAttempt>(
    'SELECT a.ticket_id,a.attempt_id,a.state,a.turn_number,a.opener_message_id FROM tickets t JOIN ticket_step_attempts a ' +
      "ON a.ticket_id=t.id AND a.state!='closed' AND a.state IN ('active','waiting') WHERE t.conversation_id=?",
    [transition.conversation_id],
  );
  if (attempt === undefined) return;
  const attempt_id = Number(attempt.attempt_id);
  if (turn === undefined) {
    if (
      steer &&
      attempt.turn_number === null &&
      opener_reached(tx, transition.conversation_id, attempt)
    )
      apply(tx, 'attempt_started', attempt_id, steer.turn_number, now);
    return;
  }
  const follows = attempt.state === 'active' && attempt.turn_number === turn.turn_number;
  switch (turn.status) {
    case 'running': {
      if (!follows) {
        if (attempt.turn_number !== null || opener_reached(tx, transition.conversation_id, attempt))
          apply(tx, 'attempt_started', attempt_id, turn.turn_number, now);
        return;
      }
      const sequence = compacted_in(tx, transition);
      if (sequence !== null)
        apply(tx, 'conversation_compacted', attempt_id, turn.turn_number, sequence, now);
      return;
    }
    case 'completed':
      if (follows) apply(tx, 'attempt_waiting', attempt_id, turn.turn_number, now);
      return;
    case 'failed':
      if (follows)
        apply(
          tx,
          'attempt_failed',
          attempt_id,
          turn.turn_number,
          failure_reason(tx, transition.conversation_id),
          now,
        );
      return;
    case 'interrupted':
    case 'unavailable': {
      if (!follows) return;
      if (stop_was_asked(transition, turn.turn_number))
        apply(tx, 'attempt_waiting', attempt_id, turn.turn_number, now);
      else {
        const resume_attempt_id = apply(
          tx,
          'attempt_interrupted',
          attempt_id,
          turn.turn_number,
          turn.status === 'interrupted'
            ? 'the agent stopped before the turn ended'
            : 'Panels restarted while the turn ran',
          now,
        );
        if (resume_attempt_id !== undefined)
          record_resume_attempt(
            tx,
            transition.conversation_id,
            turn.turn_number,
            resume_attempt_id,
          );
      }
      return;
    }
    default:
      return;
  }
}
