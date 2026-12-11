import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { PromptQueueReason } from '../conversation/contracts.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import { read_steer_file_preparation } from './data/recipient_deliveries.ts';
import { read_agent_message } from './data/agent_acceptances.ts';

export function acceptance_wait_fields(
  sql: ReadSql,
  conversation_id: string | null,
  queue_reason?: PromptQueueReason,
): { machine_waiting_reason?: string; queue_reason?: PromptQueueReason } {
  const reason =
    conversation_id === null
      ? null
      : conversation_machine_waiting_reason(sql, conversation_id, Date.now());
  if (reason !== null) return { machine_waiting_reason: reason };
  return queue_reason === undefined ? {} : { queue_reason };
}

export type MessageStatusOutcome =
  | 'pending'
  | 'held'
  | 'waiting_for_machine'
  | 'preparing_files'
  | 'delivered'
  | 'refused'
  | 'uncertain'
  | 'discarded'
  | 'recorded';

interface Status {
  message_id: string;
  outcome: MessageStatusOutcome;
  machine_waiting_reason?: string;
  queue_reason?: PromptQueueReason;
  refusal_reason?: string;
  reason?: string;
}

const EVENT_OUTCOME = {
  prompt: 'delivered',
  prompt_delivery_refused: 'refused',
  prompt_delivery_uncertain: 'uncertain',
  prompt_discarded: 'discarded',
  message_to_owner: 'recorded',
} as const;

/** Match the durable sender before reading progress. An ID alone gives no access. */
export function read_message_status(sql: ReadSql, sender: Principal, message_id: string): Status {
  const unavailable = () =>
    new PlannerError('not_found', 'No message receipt found for this sender');
  if (sender.kind === 'unidentified') throw unavailable();
  const receipt = read_agent_message(sql, message_id);
  if (receipt !== null && (receipt.source.kind !== sender.kind || receipt.source.id !== sender.id))
    throw unavailable();
  if (receipt?.receipt.result.fate === 'recorded') return { message_id, outcome: 'recorded' };
  if (receipt?.receipt.disposition === 'refused') {
    const result = receipt.receipt.result as { error?: { code: string; message: string } };
    return {
      message_id,
      outcome: 'refused',
      refusal_reason: result.error?.code,
      reason: result.error?.message,
    };
  }

  const target = receipt?.target_conversation_id ?? null;
  const journal = sql.get<{
    submission_id: string;
    attempt_id: string;
    conversation_id: string;
    state: string;
    outcome: string | null;
  }>(
    'SELECT submission_id,attempt_id,conversation_id,state,outcome FROM recipient_deliveries WHERE ' +
      (target === null ? "json_extract(payload,'$.sender_message_id')=?" : 'submission_id=?') +
      " AND json_extract(payload,'$.sender.kind')=? AND json_extract(payload,'$.sender.id')=? " +
      'ORDER BY delivery_order DESC LIMIT 1',
    [target === null ? message_id : `${target}:${message_id}`, sender.kind, sender.id],
  );
  const conversation_id = journal?.conversation_id ?? target;
  const state = journal?.state;
  if (state === 'delivered' || state === 'uncertain') return { message_id, outcome: state };
  if (state === 'dispatching') return { message_id, outcome: 'pending' };
  if (journal !== undefined && state !== 'refused' && state !== 'discarded') {
    const wait = acceptance_wait_fields(sql, conversation_id);
    if (wait.machine_waiting_reason !== undefined)
      return { message_id, outcome: 'waiting_for_machine', ...wait };
    const preparation = read_steer_file_preparation(sql, journal);
    if (preparation?.state === 'waiting' || preparation?.state === 'delivered')
      return { message_id, outcome: 'preparing_files' };
    if (state === 'held') {
      const held = sql.get<{ queue_reason: PromptQueueReason }>(
        "SELECT json_extract(payload,'$.queue_reason') AS queue_reason FROM conversation_held_prompts " +
          "WHERE conversation_id=? AND json_extract(payload,'$.sender_message_id')=? AND dispatching=0",
        [conversation_id, message_id],
      );
      if (held !== undefined)
        return { message_id, outcome: 'held', queue_reason: held.queue_reason };
    }
    return { message_id, outcome: 'pending' };
  }

  // Named HTTP sends keep their sender in the custody row and in each terminal event.
  // A lifecycle refusal can leave its event in the retired conversation.
  const event = sql.get<{
    kind: keyof typeof EVENT_OUTCOME;
    refusal_reason: string | null;
    reason: string | null;
  }>(
    "SELECT kind,json_extract(payload,'$.refusal_reason') AS refusal_reason," +
      "COALESCE(json_extract(payload,'$.refusal_detail'),json_extract(payload,'$.suppression_reason')) AS reason " +
      "FROM conversation_events WHERE json_extract(payload,'$.sender_message_id')=? " +
      "AND json_extract(payload,'$.sender.kind')=? AND json_extract(payload,'$.sender.id')=? " +
      "AND kind IN ('prompt','prompt_delivery_refused','prompt_delivery_uncertain','prompt_discarded','message_to_owner') " +
      'ORDER BY created_at DESC,sequence DESC LIMIT 1',
    [message_id, sender.kind, sender.id],
  );
  const outcome =
    state === 'refused' || state === 'discarded' ? state : event && EVENT_OUTCOME[event.kind];
  if (outcome === undefined) throw unavailable();
  // A journal entry can settle in the absence of a terminal event.
  const result = JSON.parse(journal?.outcome ?? '{}') as {
    reason?: string;
    refusal_reason?: string;
  };
  return {
    message_id,
    outcome,
    reason: event?.reason ?? result.reason,
    refusal_reason: result.refusal_reason ?? event?.refusal_reason ?? undefined,
  };
}
