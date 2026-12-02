/**
 * The Worker step: the one owner of every change to a Ticket's worker-step claim.
 *
 * Callers name what happened. This module decides what the claim becomes, and it is the only
 * writer of the claim. Decision notes travel inside a step opener, so the opener's outcome also
 * decides whether its notes travelled. The recipient ledger holds that outcome; a note only
 * records which opener carried it.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { CHIEF } from '../../core/contracts.ts';
import { capture_ticket_attention } from '../../notifications/attention.ts';
import { create_worker_error_wake } from '../../manager_wakes/data.ts';
import {
  WORKER_STEP_MESSAGE_PREFIX,
  worker_step_message_id_for_claim,
} from '../../runtime/worker_memory.ts';
import type { WorkerStepClaim } from '../contracts.ts';

/** The conversation answered a step opener. */
export type StepOpenerOutcome =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'refused'; readonly reason: string | null }
  | { readonly kind: 'discarded'; readonly reason: string | null }
  | { readonly kind: 'uncertain' };

/** The claim a guarded event expects to find. */
export interface ExpectedClaim {
  readonly claim: WorkerStepClaim;
  readonly revision: number;
}

export type WorkerStepEvent =
  /** The opener's first or a later outcome. Only the claim that sent it is changed. */
  | {
      readonly kind: 'opener';
      readonly claim_revision: number;
      readonly outcome: StepOpenerOutcome;
    }
  /** The opener was never handed to the conversation. */
  | { readonly kind: 'opener_not_sent'; readonly claim_revision: number }
  /** A proposal was filed or decided, or the stage moved. The step is over. */
  | { readonly kind: 'proposal_settled' }
  /** The run went idle while the step was out and no proposal was filed. */
  | {
      readonly kind: 'stopped_without_proposal';
      readonly claim_revision: number;
      readonly stage_label: string;
    }
  /** An explicit restart or a work move ends the old step. */
  | { readonly kind: 'released_for_restart' }
  | { readonly kind: 'released_for_move'; readonly claim_revision: number }
  /** A restart, or a recovery after a deploy, failed. */
  | {
      readonly kind: 'failed';
      readonly expected: ExpectedClaim;
      readonly reason: string;
      readonly notify_supervisor?: boolean;
      readonly notify_existing_error?: boolean;
    }
  /** A recovery prompt resumed a user-owned stage, whose opener needs no open step. */
  | { readonly kind: 'recovery_resumed_user_stage'; readonly claim_revision: number }
  /** A recovery prompt continues an interrupted step. */
  | {
      readonly kind: 'recovery_restored';
      readonly conversation_id: string;
      readonly expected_revision: number;
    };

/** Refusals that mean the Worker cannot start until someone restarts it. */
const START_FAILURES = new Set(['backend_did_not_start', 'model_resolution_failed']);
/** A queued opener that a finished Ticket dropped. That is the end of the run, not a failure. */
const TERMINAL_STAGE_DISCARD = 'ticket_stage_is_terminal';

interface ClaimRow {
  readonly worker_step_claim: WorkerStepClaim;
  readonly worker_step_claim_revision: number;
  readonly manager_kind: string;
  readonly manager_id: string | null;
  readonly title: string;
  readonly stage: string;
  readonly conversation_id: string | null;
}

function claim_row(sql: ReadSql, ticket_id: string): ClaimRow | undefined {
  return sql.get<ClaimRow>(
    'SELECT worker_step_claim,worker_step_claim_revision,manager_kind,manager_id,title,stage,conversation_id FROM tickets WHERE id=?',
    [ticket_id],
  );
}

/** The only writer of the claim. An error notifies the Ticket's supervisor once. */
export function write_claim(
  tx: TransactionSql,
  ticket_id: string,
  claim: WorkerStepClaim,
  now: number,
  options: {
    error_reason?: string;
    notify_supervisor?: boolean;
    notify_existing_error?: boolean;
  } = {},
): void {
  const before = claim_row(tx, ticket_id);
  if (before === undefined) return;
  tx.run(
    'UPDATE tickets SET worker_step_claim=?,updated_at=?,worker_step_claim_revision=CASE WHEN worker_step_claim=? THEN worker_step_claim_revision ELSE worker_step_claim_revision+1 END WHERE id=?',
    [claim, now, claim, ticket_id],
  );
  if (
    options.notify_supervisor !== false &&
    claim === 'errored' &&
    (before.worker_step_claim !== claim || options.notify_existing_error === true)
  ) {
    const target =
      before.manager_kind === 'chief'
        ? CHIEF
        : before.manager_id && tx.get('SELECT 1 FROM managers WHERE id=?', [before.manager_id])
          ? { kind: 'manager' as const, id: before.manager_id }
          : null;
    if (target)
      create_worker_error_wake(tx, {
        target,
        ticket_id,
        claim_revision:
          before.worker_step_claim_revision + (before.worker_step_claim === claim ? 0 : 1),
        ticket_title: before.title,
        error_reason: options.error_reason!,
        now,
      });
  }
  capture_ticket_attention(tx, ticket_id, now);
}

/** Notes that an opener carried and that did not reach the agent wait for the next opener. */
function return_notes(tx: TransactionSql, ticket_id: string, claim_revision: number): void {
  const prefix = `${worker_step_message_id_for_claim(ticket_id, claim_revision)}|decision|`;
  tx.run(
    "UPDATE ticket_decision_messages SET travel_state='waiting',conversation_id=NULL WHERE ticket_id=? AND travel_state='sent' AND substr(sender_message_id,1,?)=?",
    [ticket_id, prefix.length, prefix],
  );
}

function forget_tentative_opener(tx: TransactionSql, ticket_id: string, stage: string): void {
  tx.run('DELETE FROM ticket_paired_stage_openers WHERE ticket_id=? AND stage=?', [
    ticket_id,
    stage,
  ]);
}

function is_user_owned_opener(tx: ReadSql, ticket_id: string, stage: string): boolean {
  return (
    tx.get('SELECT 1 FROM ticket_paired_stage_openers WHERE ticket_id=? AND stage=?', [
      ticket_id,
      stage,
    ]) !== undefined
  );
}

/**
 * Apply one event. Returns the new claim revision when the claim changed, otherwise null.
 * Guarded events change nothing unless the Ticket still holds the claim they name.
 */
export function apply_worker_step_event(
  tx: TransactionSql,
  ticket_id: string,
  event: WorkerStepEvent,
  now: number,
): number | null {
  const row = claim_row(tx, ticket_id);
  if (row === undefined) return null;
  const holds = (claim: WorkerStepClaim, revision: number) =>
    row.worker_step_claim === claim && row.worker_step_claim_revision === revision;
  const to = (claim: WorkerStepClaim, options: Parameters<typeof write_claim>[4] = {}) => {
    write_claim(tx, ticket_id, claim, now, options);
    return claim_row(tx, ticket_id)!.worker_step_claim_revision;
  };
  switch (event.kind) {
    case 'opener': {
      const outcome = event.outcome;
      if (outcome.kind === 'discarded' && outcome.reason === TERMINAL_STAGE_DISCARD) return null;
      if (outcome.kind === 'refused' || outcome.kind === 'discarded')
        return_notes(tx, ticket_id, event.claim_revision);
      if (!holds('out', event.claim_revision)) return null;
      const user_owned = is_user_owned_opener(tx, ticket_id, row.stage);
      if (outcome.kind === 'accepted') return user_owned ? to('none') : null;
      if (outcome.kind === 'uncertain')
        return to('errored', { error_reason: 'delivery uncertain' });
      if (outcome.kind === 'refused' && !user_owned && START_FAILURES.has(outcome.reason ?? ''))
        return to('errored', { error_reason: `could not start (${outcome.reason})` });
      if (user_owned) forget_tentative_opener(tx, ticket_id, row.stage);
      return to('none');
    }
    case 'opener_not_sent': {
      return_notes(tx, ticket_id, event.claim_revision);
      if (!holds('out', event.claim_revision)) return null;
      if (is_user_owned_opener(tx, ticket_id, row.stage))
        forget_tentative_opener(tx, ticket_id, row.stage);
      return to('none');
    }
    case 'proposal_settled':
      return row.worker_step_claim === 'none' ? null : to('none');
    case 'stopped_without_proposal':
      if (!holds('out', event.claim_revision)) return null;
      return to('errored', {
        error_reason: `stopped without a ${event.stage_label} proposal`,
      });
    case 'released_for_restart':
      return row.worker_step_claim === 'none' ? null : to('none');
    case 'released_for_move':
      return holds('out', event.claim_revision) ? to('none') : null;
    case 'failed':
      if (!holds(event.expected.claim, event.expected.revision)) return null;
      return to('errored', {
        error_reason: event.reason,
        notify_supervisor: event.notify_supervisor,
        notify_existing_error: event.notify_existing_error,
      });
    case 'recovery_resumed_user_stage':
      return holds('out', event.claim_revision) ? to('none') : null;
    case 'recovery_restored':
      if (
        row.conversation_id !== event.conversation_id ||
        !holds('errored', event.expected_revision)
      )
        return null;
      return to('out');
  }
}

/** Reaching Done ends the step: the claim rests and every note that has not closed closes. */
export function end_for_done(tx: TransactionSql, ticket_id: string, now: number): void {
  tx.run(
    "UPDATE ticket_decision_messages SET travel_state='closed' WHERE ticket_id=? AND travel_state!='closed'",
    [ticket_id],
  );
  apply_worker_step_event(tx, ticket_id, { kind: 'proposal_settled' }, now);
}

/** Read a ledger state as an opener outcome. Unsettled states are not outcomes yet. */
export function opener_outcome_from_ledger(
  state: string,
  reason: string | null,
): StepOpenerOutcome | null {
  switch (state) {
    case 'delivered':
      return { kind: 'accepted' };
    case 'refused':
      return { kind: 'refused', reason };
    case 'discarded':
      return { kind: 'discarded', reason };
    case 'uncertain':
      return { kind: 'uncertain' };
    default:
      return null;
  }
}

/**
 * The recipient ledger settled a prompt. If it was a step opener, apply its outcome to the claim
 * that sent it. Called in the same write as the ledger's own settle.
 */
export function settle_step_opener(
  tx: TransactionSql,
  sender_message_id: string,
  state: string,
  reason: string | null,
  now: number,
): void {
  // Most prompts are not step openers. An opener's id names its Ticket and claim revision.
  if (!sender_message_id.startsWith(WORKER_STEP_MESSAGE_PREFIX)) return;
  const named = sender_message_id.slice(WORKER_STEP_MESSAGE_PREFIX.length);
  const split = named.lastIndexOf(':');
  const revision = Number(named.slice(split + 1));
  if (split < 0 || !Number.isInteger(revision)) return;
  const intent = tx.get<{ ticket_id: string; claim_revision: number }>(
    'SELECT ticket_id,claim_revision FROM worker_step_dispatch_intents WHERE ticket_id=? AND claim_revision=? AND sender_message_id=?',
    [named.slice(0, split), revision, sender_message_id],
  );
  if (intent === undefined) return;
  const outcome = opener_outcome_from_ledger(state, reason);
  if (outcome === null) return;
  apply_worker_step_event(
    tx,
    intent.ticket_id,
    { kind: 'opener', claim_revision: intent.claim_revision, outcome },
    now,
  );
}
