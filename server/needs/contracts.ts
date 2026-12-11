/**
 * A need is one thing a runner must do, keyed by the occasion that caused it. See
 * `docs/needs.md` for the life of a need.
 */
import type { Principal } from '../core/contracts.ts';

export type NeedKind =
  /** A Ticket's attempt needs its opener: the stage's instruction and any decision notes. Keyed
   * by attempt id. In flight while the attempt is active, done once a paired stage's opener ran. */
  | 'step_opener'
  /** A Manager or the Chief holds a parked proposal, or a previous holder hears where a review
   * went. The current notice is keyed by field and holder, so a refile keeps that notice. */
  | 'review_notice'
  /** A supervised Ticket's attempt errored. Keyed by attempt id. */
  | 'error_alert'
  /** A Ticket's conversation compacted its working context during the attempt's turn: the Worker
   * hears what it lost. Keyed by attempt id and the compaction's sequence. */
  | 'memory_notice'
  /** A measure source failed. Keyed by source, episode and responsibility. Written, not derived. */
  | 'source_failure_notice'
  /** An agent's message ended discarded or refused: its sender hears once. Keyed by the message's
   * ledger submission. Written by the ledger's settle point. */
  | 'delivery_failure_notice'
  /** A Ticket moved to another Manager or the Chief: the new one hears once. Keyed by the Ticket,
   * the new assignee and the time. Written by the needs observer of `apply()`. */
  | 'assignment_notice'
  /** A Ticket entered its terminal Stage. Keyed by the Ticket. */
  | 'completion_notice';

/**
 * `open`: wanted, not started. `in_flight`: handed to a runner. `done`: the runner reported
 * success; the row stays only while its key is still derived, so it cannot repeat. `stopping`:
 * the occasion ended while the work was in flight; the row goes once its runner settles.
 */
export type NeedState = 'open' | 'in_flight' | 'done' | 'stopping';

/** The kinds that the rule set derives from Ticket state. The others are written by their source. */
export const DERIVED_KINDS: readonly NeedKind[] = [
  'step_opener',
  'review_notice',
  'error_alert',
  'memory_notice',
];

/** A need that Ticket state calls for now. */
export interface DerivedNeed {
  readonly need_key: string;
  readonly kind: NeedKind;
  readonly recipient: Principal;
  /** A notice's line. Null for a step opener or a memory notice, which the mover composes. */
  readonly summary: string | null;
}

/** An owner notice names the Ticket where the owner reads it. Other notices name their agent. */
export interface NoticeRecipient {
  readonly kind: 'owner' | 'chief' | 'manager' | 'ticket';
  readonly id: string;
}

/** The submission identity of a notice message. Delivery recognises notices by it. */
export const NOTICE_SUBMISSION_PREFIX = 'notice_';
