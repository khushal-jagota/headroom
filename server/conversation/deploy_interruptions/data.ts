/**
 * Deployment attribution and factual receipts use the caller's write door. The Ticket core resumes
 * a Ticket's interrupted step from the turn's own report, so only non-Ticket conversations receive
 * the recovery prompt. A Ticket's interruption notice can ride on its resume opener or on an
 * ordinary prompt that takes up that same attempt.
 */
import { randomUUID } from 'node:crypto';
import { manager_agent_key } from '../../managers/data.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import {
  read_workspace_states_for_tickets,
  ticket_id_for_conversation,
} from '../../ticket_workspaces/data.ts';
import type { DeploymentRecoveryReference } from '../contracts.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';
import type { DeliverySettlement, OpenRunTurn } from '../record/contracts.ts';
import { apply } from '../../tickets/core/apply.ts';
import { decision_notes, read_resume_attempt } from '../../tickets/data/step_attempts.ts';
import { retained_run_is_unresolved } from '../record/data/lifecycle.ts';
import { combine_capture_states, matches_occurrence } from './logic/rules.ts';
import { interruption_identity } from './identity.ts';
import type {
  CaptureManifest,
  InterruptionAccount,
  InterruptionSummary,
  OwnerKind,
  RecoveryState,
} from './contracts.ts';
interface InterruptionRow {
  interruption_id: string;
  capture_id: string;
  deployment_id: string;
  source_conversation_id: string;
  turn_number: number;
  occurrence_id: string | null;
  runtime_epoch: string | null;
  display_name: string;
  owner_kind: OwnerKind;
  owner_id: string | null;
  original_status: string;
  recovery_state: RecoveryState;
  detail: string;
  exact_match: number;
  resume_attempt_id: number | null;
}
export function runtime_epoch(sql: ReadSql): string | null {
  const row = sql.get<{ epoch: string }>(
    'SELECT epoch FROM conversation_runtime_epoch WHERE singleton=1',
  );
  if (row) return row.epoch;
  if (!sql.get("SELECT 1 FROM sqlite_master WHERE name='signal_publication_meta'")) return null;
  return (
    sql.get<{ runtime_epoch: string }>(
      'SELECT runtime_epoch FROM signal_publication_meta WHERE singleton=1',
    )?.runtime_epoch ?? null
  );
}
export function reconcile(
  tx: TransactionSql,
  manifests: readonly CaptureManifest[],
  now: number,
  open_runs?: ReadonlyMap<string, OpenRunTurn>,
): void {
  for (const manifest of manifests)
    import_captured_turns(tx, manifest, { ended_by: 'A deployment' });
  tx.run(
    'INSERT INTO conversation_runtime_epoch VALUES (1,?) ON CONFLICT(singleton) DO ' +
      'UPDATE SET epoch=excluded.epoch',
    [randomUUID().replaceAll('-', '')],
  );
  for (const { conversation_id, turn_number } of tx.all<{
    conversation_id: string;
    turn_number: number;
  }>(
    'SELECT DISTINCT conversation_id,turn_number FROM deploy_interruption_deliveries ' +
      "WHERE status='intent'",
  )) {
    const retained = open_runs?.get(conversation_id);
    if (
      retained?.prompt_admission_pending &&
      retained.executor_process_current &&
      retained.turn_number === turn_number
    )
      continue;
    settle_delivery(
      tx,
      conversation_id,
      [
        {
          kind: 'attempt',
          identity: `prompt:${turn_number}`,
          operation: 'prompt',
          turn_number,
          status: 'unknown',
          provider_identity: null,
        },
      ],
      {
        now,
        failure_reason:
          'Recovery delivery outcome is unknown. Inspect current work before another action.',
      },
    );
  }
  for (const row of tx.all<InterruptionRow>(
    "SELECT * FROM deploy_interruptions WHERE recovery_state IN ('awaiting_action','unable_to_resume') " +
      "AND owner_kind IN ('ticket','unknown')",
  )) {
    if (ticket_was_deleted(tx, interruption_ticket_id(tx, row)))
      tx.run(
        "UPDATE deploy_interruptions SET recovery_state='closed',detail=detail || ? WHERE interruption_id=?",
        [' The Ticket was deleted.', row.interruption_id],
      );
  }
}
export function import_captured_turns(
  tx: TransactionSql,
  manifest: CaptureManifest,
  options: {
    ended_by: string;
    turn_notes?: ReadonlyMap<string, string>;
  },
): void {
  const old_epoch = runtime_epoch(tx);
  tx.run('INSERT OR IGNORE INTO deploy_interruption_accounts VALUES (?,?,?,?,?)', [
    manifest.capture_id,
    manifest.deployment_id,
    manifest.captured_at,
    manifest.state,
    manifest.detail,
  ]);
  for (const turn of manifest.turns) {
    const id = interruption_identity(manifest, turn);
    if (tx.get('SELECT 1 FROM deploy_interruptions WHERE interruption_id=?', [id])) continue;
    const occurrence = tx.get<{ occurrence_id: string }>(
      'SELECT occurrence_id FROM conversation_turn_occurrences WHERE conversation_id=? ' +
        'AND turn_number=?',
      [turn.conversation_id, turn.turn_number],
    );
    const fact = tx.get<{ status: string }>(
      'SELECT status FROM conversation_lifecycle_facts WHERE conversation_id=? AND ' +
        "kind='turn' AND turn_number=?",
      [turn.conversation_id, turn.turn_number],
    );
    const exists =
      tx.get('SELECT 1 FROM conversations WHERE conversation_id=?', [turn.conversation_id]) !==
      undefined;
    const native_unresolved = retained_run_is_unresolved(tx, turn.conversation_id);
    const matched =
      !native_unresolved &&
      matches_occurrence(
        turn.occurrence_id,
        occurrence?.occurrence_id ?? null,
        turn.runtime_epoch,
        old_epoch,
        fact?.status ?? null,
      );
    let detail =
      turn.original_status === 'intent'
        ? `${options.ended_by} stopped this turn before its launch outcome was certain. External actions can remain uncertain.`
        : `${options.ended_by} ended this turn. External actions can remain uncertain.`;
    let state: RecoveryState = matched ? 'awaiting_action' : 'historical';
    if (native_unresolved)
      detail = 'The native executor owns this turn. A VPS stop does not prove termination.';
    if (
      tx.get(
        'SELECT 1 FROM deploy_interruption_deliveries WHERE conversation_id=? AND ' +
          "turn_number=? AND status IN ('intent','unknown') LIMIT 1",
        [turn.conversation_id, turn.turn_number],
      )
    ) {
      state = 'unable_to_resume';
      detail += ' Recovery delivery outcome is unknown. No automatic retry occurred.';
    }
    const note = options.turn_notes?.get(JSON.stringify([turn.conversation_id, turn.turn_number]));
    if (note !== undefined) detail += ' ' + note;
    if (!exists) detail += ' Its conversation is unavailable after restore.';
    else if (!matched)
      detail +=
        ' This historical account does not match an unresolved turn in the current database.';
    tx.run(
      'INSERT INTO deploy_interruptions (interruption_id,capture_id,deployment_id,source_conversation_id,' +
        'turn_number,occurrence_id,runtime_epoch,display_name,owner_kind,owner_id,original_status,' +
        'recovery_state,detail,exact_match) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [
        id,
        manifest.capture_id,
        manifest.deployment_id,
        turn.conversation_id,
        turn.turn_number,
        turn.occurrence_id,
        turn.runtime_epoch,
        turn.display_name,
        turn.owner_kind,
        turn.owner_id,
        turn.original_status,
        state,
        detail,
        Number(matched),
      ],
    );
  }
}
export function read_summary(sql: ReadSql): InterruptionSummary {
  const accounts = new Map<string, InterruptionAccount>();
  for (const account of sql.all<{
    capture_id: string;
    deployment_id: string;
    capture_state: CaptureManifest['state'];
    detail: string | null;
  }>(
    'SELECT capture_id,deployment_id,capture_state,detail FROM ' +
      'deploy_interruption_accounts ORDER BY captured_at DESC,capture_id',
  )) {
    const entries = sql
      .all<InterruptionRow & { live_conversation_id: string | null; ticket_stage: string | null }>(
        'SELECT d.*,c.conversation_id AS live_conversation_id,t.stage AS ticket_stage FROM ' +
          'deploy_interruptions d LEFT JOIN conversations c ON ' +
          'c.conversation_id=d.source_conversation_id LEFT JOIN tickets t ON ' +
          "d.owner_kind='ticket' AND t.id=d.owner_id WHERE d.capture_id=? ORDER BY " +
          'd.display_name,d.interruption_id',
        [account.capture_id],
      )
      .map((row) => {
        const closed =
          row.ticket_stage === 'done' &&
          ['awaiting_action', 'unable_to_resume'].includes(row.recovery_state);
        return {
          interruption_id: row.interruption_id,
          deployment_id: row.deployment_id,
          conversation_id: row.live_conversation_id,
          display_name: row.display_name,
          owner_kind: row.owner_kind,
          owner_id: row.owner_id,
          original_status: row.original_status,
          recovery_state: closed ? ('closed' as const) : row.recovery_state,
          detail: row.detail + (closed ? ' The Ticket is complete.' : ''),
        };
      });
    const existing = accounts.get(account.deployment_id);
    if (!existing)
      accounts.set(account.deployment_id, {
        deployment_id: account.deployment_id,
        capture_state: account.capture_state,
        detail: account.detail,
        entries,
      });
    else {
      existing.capture_state = combine_capture_states(
        existing.capture_state,
        account.capture_state,
      );
      existing.entries.push(...entries);
      existing.detail =
        [...new Set([existing.detail, account.detail].filter(Boolean))].join(' ') || null;
    }
  }
  return { accounts: [...accounts.values()] };
}
export function bind_delivery(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number,
  references?: readonly DeploymentRecoveryReference[] | null,
  recovery_sender_message_ids?: ReadonlyMap<string, string>,
  sender_message_ids: readonly (string | null)[] = [],
): void {
  record_delivery_intents(
    tx,
    conversation_id,
    turn_number,
    eligible_references(tx, conversation_id, turn_number, references ?? null, sender_message_ids),
    recovery_sender_message_ids,
  );
}
function eligible_references(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number,
  references: readonly DeploymentRecoveryReference[] | null,
  sender_message_ids: readonly (string | null)[],
): readonly DeploymentRecoveryReference[] {
  return (references ?? recovery_candidates(tx, conversation_id)).filter(
    (reference) =>
      recovery_blocker(tx, conversation_id, reference, {
        delivery_turn_number: turn_number,
        automatic: references !== null,
        sender_message_ids,
      }) === null,
  );
}
function record_delivery_intents(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number,
  admitted: readonly DeploymentRecoveryReference[],
  recovery_sender_message_ids?: ReadonlyMap<string, string>,
): void {
  for (const reference of admitted) {
    tx.run(
      'INSERT OR IGNORE INTO deploy_interruption_deliveries ' +
        '(interruption_id,conversation_id,turn_number,status,recovery_sender_message_id) ' +
        "VALUES (?,?,?,'intent',?)",
      [
        reference.interruption_id,
        conversation_id,
        turn_number,
        recovery_sender_message_ids?.get(reference.interruption_id) ?? null,
      ],
    );
  }
}
function recovery_candidates(
  sql: ReadSql,
  conversation_id: string,
): readonly DeploymentRecoveryReference[] {
  return sql.all<DeploymentRecoveryReference>(
    'SELECT interruption_id FROM deploy_interruptions d ' +
      "WHERE d.source_conversation_id=? AND d.recovery_state='awaiting_action' " +
      'AND d.exact_match=1 ORDER BY d.interruption_id',
    [conversation_id],
  );
}
export function admit_bound_delivery(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number,
  explicit_admissions: readonly DeploymentRecoveryReference[] | null,
  sender_message_ids: readonly (string | null)[] = [],
): string | null {
  const admitted =
    explicit_admissions ??
    eligible_references(tx, conversation_id, turn_number, null, sender_message_ids);
  if (explicit_admissions === null)
    record_delivery_intents(tx, conversation_id, turn_number, admitted);
  const admitted_ids = new Set(admitted.map((reference) => reference.interruption_id));
  const details: string[] = [];
  for (const row of tx.all<{ interruption_id: string; detail: string }>(
    'SELECT d.interruption_id,d.detail FROM deploy_interruption_deliveries x JOIN deploy_interruptions d USING(interruption_id) ' +
      "WHERE x.conversation_id=? AND x.turn_number=? AND x.status='intent' ORDER BY d.interruption_id",
    [conversation_id, turn_number],
  )) {
    if (admitted_ids.has(row.interruption_id)) details.push(row.detail);
    else
      tx.run(
        'DELETE FROM deploy_interruption_deliveries WHERE interruption_id=? AND conversation_id=? AND turn_number=?',
        [row.interruption_id, conversation_id, turn_number],
      );
  }
  if (!details.length) return null;
  return (
    '[Panels deployment interruption context]\n' +
    details.join('\n') +
    '\nThe previous work did not resume automatically. Inspect current work before repeating any external action. Do not replay unknown prompts or permission answers.'
  );
}
export function settle_delivery(
  tx: TransactionSql,
  conversation_id: string,
  facts: readonly LifecycleFact[],
  options: Omit<DeliverySettlement, 'facts'>,
): void {
  for (const fact of facts) {
    if (fact.kind !== 'attempt' || fact.operation !== 'prompt') continue;
    if (
      fact.status !== 'suppressed' &&
      fact.status !== 'started' &&
      fact.status !== 'refused' &&
      fact.status !== 'unknown'
    )
      continue;
    const turn_number = fact.turn_number;
    const key = [conversation_id, turn_number];
    const deliveries = tx.all<
      Pick<InterruptionRow, 'interruption_id' | 'resume_attempt_id' | 'recovery_state'>
    >(
      'SELECT d.interruption_id,d.resume_attempt_id,d.recovery_state ' +
        'FROM deploy_interruption_deliveries x JOIN deploy_interruptions d USING(interruption_id) ' +
        "WHERE x.conversation_id=? AND x.turn_number=? AND x.status='intent'",
      key,
    );
    if (deliveries.length === 0) continue;
    const status =
      fact.status === 'started' && options.composed_content_delivered === false
        ? 'context_not_delivered'
        : fact.status;
    if (status === 'suppressed')
      tx.run(
        "DELETE FROM deploy_interruption_deliveries WHERE conversation_id=? AND turn_number=? AND status='intent'",
        key,
      );
    else
      tx.run(
        "UPDATE deploy_interruption_deliveries SET status=? WHERE conversation_id=? AND turn_number=? AND status='intent'",
        [status, ...key],
      );

    const settled_attempts = new Map<number, string | null>();
    for (const delivery of deliveries) {
      if (delivery.recovery_state !== 'awaiting_action') continue;
      const attempt_id =
        delivery.resume_attempt_id === null ? null : Number(delivery.resume_attempt_id);
      if (status === 'suppressed' || (status === 'context_not_delivered' && attempt_id !== null)) {
        // A native command may start without the composed notice. Like suppression, this
        // leaves the resume available. Release an opener whose preparation never reached send.
        if (attempt_id !== null) {
          const attempt = read_resume_attempt(tx, attempt_id, conversation_id);
          if (attempt?.opener_dispatch === 'prepared')
            apply(tx, 'opener_not_sent', attempt_id, options.now);
        }
        continue;
      }
      let reason =
        status === 'started'
          ? null
          : status === 'context_not_delivered'
            ? 'The backend did not receive the recovery notice.'
            : (options.failure_reason ??
              (status === 'unknown'
                ? 'Recovery delivery is uncertain.'
                : 'The recovery prompt was refused.'));
      if (attempt_id !== null) {
        if (!settled_attempts.has(attempt_id)) {
          if (status === 'started') {
            const blocker = recovery_blocker(tx, conversation_id, delivery, {
              delivery_turn_number: turn_number,
              sender_message_ids: options.sender_message_ids,
              settling: true,
            });
            if (blocker !== null) reason = `Recovery stopped because ${blocker}.`;
          }
          if (status !== 'started' || reason === null) {
            const attempt = read_resume_attempt(tx, attempt_id, conversation_id);
            const opener_delivered =
              status === 'started' &&
              attempt?.opener_message_id != null &&
              options.sender_message_ids?.includes(attempt.opener_message_id);
            if (attempt !== null && !opener_delivered)
              apply(
                tx,
                'resume_delivery_settled',
                attempt_id,
                conversation_id,
                turn_number,
                reason,
                options.now,
              );
          }
          settled_attempts.set(attempt_id, reason);
        }
        reason = settled_attempts.get(attempt_id)!;
      }
      tx.run(
        'UPDATE deploy_interruptions SET recovery_state=?,detail=detail || ? WHERE interruption_id=?',
        [
          reason === null ? 'resumed' : 'unable_to_resume',
          ' ' + (reason ?? 'Recovery started with this notice in its backend prompt.'),
          delivery.interruption_id,
        ],
      );
    }
  }
}
function interruption_ticket_id(sql: ReadSql, row: InterruptionRow): string | null {
  if (row.owner_kind === 'ticket' && row.owner_id !== null) return row.owner_id;
  if (row.owner_kind !== 'ticket' && row.owner_kind !== 'unknown') return null;
  // A Worker from before workspace registration can still have its recorded launch identity.
  return (
    ticket_id_for_conversation(sql, row.source_conversation_id) ??
    sql.get<{ ticket_id: string }>(
      "SELECT json_extract(owner.value,'$[1]') AS ticket_id FROM conversations c " +
        'JOIN json_each(c.identity_environment_variables) owner ' +
        "ON json_extract(owner.value,'$[0]')='PLAN_TICKET_ID' WHERE c.conversation_id=? LIMIT 1",
      [row.source_conversation_id],
    )?.ticket_id ??
    null
  );
}
function ticket_was_deleted(sql: ReadSql, ticket_id: string | null): boolean {
  return (
    ticket_id !== null && read_workspace_states_for_tickets(sql, [ticket_id])[0]?.deleted === true
  );
}
function owner_blocker(sql: ReadSql, row: InterruptionRow, automatic: boolean): string | null {
  const conversation_id = row.source_conversation_id;
  if (!sql.get('SELECT 1 FROM conversations WHERE conversation_id=?', [conversation_id]))
    return 'the captured conversation is unavailable';
  const ticket_id = interruption_ticket_id(sql, row);
  if (row.owner_kind === 'ticket' || ticket_id !== null) {
    if (ticket_was_deleted(sql, ticket_id)) return 'the Ticket was deleted';
    return automatic ? 'the Ticket resumes through its step' : null;
  }
  if (row.owner_kind === 'chief' || row.owner_kind === 'manager') {
    let key: string;
    try {
      key = row.owner_kind === 'chief' ? 'chief_of_staff' : manager_agent_key(row.owner_id!);
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      return `the Manager conversation identity conflicts: ${error.message}`;
    }
    const agent = sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [key],
    );
    if (!agent || agent.conversation_id !== conversation_id)
      return 'the owner conversation link changed';
  } else if (sql.get('SELECT 1 FROM agents WHERE conversation_id=?', [conversation_id]))
    return 'the conversation now has a different owner';
  return null;
}
export function recovery_blocker(
  sql: ReadSql,
  conversation_id: string,
  reference: DeploymentRecoveryReference,
  options: {
    delivery_turn_number?: number;
    automatic?: boolean;
    sender_message_ids?: readonly (string | null)[];
    settling?: boolean;
  } = {},
): string | null {
  if (
    retained_run_is_unresolved(sql, conversation_id) &&
    !(
      options.delivery_turn_number !== undefined &&
      !sql.get(
        'SELECT 1 FROM machine_runs AS r LEFT JOIN machine_presence AS p ON p.machine_id=r.machine_id ' +
          "WHERE r.conversation_id=? AND r.stop_state!='closed' AND r.executor_incarnation " +
          'IS NOT p.executor_incarnation',
        [conversation_id],
      )
    )
  )
    return 'native executor reconciliation owns this turn';
  const row = sql.get<InterruptionRow>(
    'SELECT * FROM deploy_interruptions WHERE interruption_id=?',
    [reference.interruption_id],
  );
  if (!row || row.source_conversation_id !== conversation_id || !row.exact_match)
    return 'the interruption identity does not match';
  if (row.recovery_state !== 'awaiting_action') return 'the interruption is no longer eligible';
  const reason = owner_blocker(sql, row, options.automatic ?? false);
  if (reason !== null) return reason;
  if (
    options.delivery_turn_number !== undefined &&
    sql.get(
      'SELECT 1 FROM deploy_interruption_deliveries WHERE interruption_id=? ' +
        "AND status='intent' AND turn_number<>?",
      [row.interruption_id, options.delivery_turn_number],
    )
  )
    return 'another delivery holds the interruption';
  if (row.resume_attempt_id !== null) {
    const attempt = read_resume_attempt(
      sql,
      Number(row.resume_attempt_id),
      conversation_id,
      !options.settling,
    );
    if (attempt === null) return 'the Ticket no longer holds the eligible resume attempt';
    const carries_opener =
      attempt.opener_message_id !== null &&
      options.sender_message_ids?.includes(attempt.opener_message_id);
    if (!carries_opener && decision_notes(sql, Number(attempt.attempt_id)).length > 0)
      return 'the resume opener carries undelivered decision notes';
  }
  return null;
}
export function select_recoveries(
  sql: ReadSql,
): ReadonlyMap<string, readonly DeploymentRecoveryReference[]> {
  const selected = new Map<string, DeploymentRecoveryReference[]>();
  for (const row of sql.all<InterruptionRow>(
    'SELECT * FROM deploy_interruptions WHERE exact_match=1 AND ' +
      "recovery_state='awaiting_action' AND owner_kind!='ticket' ORDER BY interruption_id",
  )) {
    const reference = { interruption_id: row.interruption_id };
    if (
      recovery_blocker(sql, row.source_conversation_id, reference, { automatic: true }) === null
    ) {
      const group = selected.get(row.source_conversation_id) ?? [];
      group.push(reference);
      selected.set(row.source_conversation_id, group);
    }
  }
  return selected;
}
export function admit_recovery(
  tx: TransactionSql,
  conversation_id: string,
  references: readonly DeploymentRecoveryReference[],
  _now: number,
  turn_number?: number,
  sender_message_id?: string | null,
): string | null {
  for (const reference of references) {
    const reason = recovery_blocker(tx, conversation_id, reference, {
      delivery_turn_number: turn_number,
      automatic: true,
    });
    if (reason !== null) {
      tx.run('UPDATE deploy_interruptions SET detail=detail || ? WHERE interruption_id=?', [
        ' Recovery suppressed: ' + reason + '.',
        reference.interruption_id,
      ]);
      return reason;
    }
  }
  if (turn_number === undefined) return null;
  record_delivery_intents(
    tx,
    conversation_id,
    turn_number,
    references,
    sender_message_id == null
      ? undefined
      : new Map(references.map((ref) => [ref.interruption_id, sender_message_id])),
  );
  return null;
}

/** A rewritten never-ran prompt closes its Mac interruption. */
export function close_machine_interruption_of_turn(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number | bigint,
  outcome: string,
): void {
  const rows = tx.all<{ interruption_id: string }>(
    "SELECT interruption_id FROM deploy_interruptions WHERE source_conversation_id=? AND turn_number=? AND deployment_id LIKE 'mac-process:%' AND recovery_state IN ('awaiting_action','unable_to_resume') ORDER BY rowid",
    [conversation_id, turn_number],
  );
  for (const row of rows) {
    tx.run(
      "UPDATE deploy_interruptions SET recovery_state='closed',detail=detail||? WHERE interruption_id=?",
      [' ' + outcome, row.interruption_id],
    );
  }
}
