import { ownerReceipt } from '../../core/authority/logic.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import {
  admit_recipient_delivery,
  finish_recipient_delivery,
} from '../../message_delivery/data/recipient_deliveries.ts';
import { release_admission_leases } from '../../runtime/admission_locks.ts';
import { save_held_prompt } from '../record/held_prompts.ts';
/** Sends, held prompts, and the drain that delivers them. */
import { ConversationState, own_settlement, set_phase } from './state.ts';
import {
  HeldPromptsChangedFrame,
  MessageToAgentEventPayload,
  MessageToOwnerEventPayload,
} from '../events.ts';
import type { MessageContent } from '../message_content.ts';
import type {
  SendOptions,
  PromptDeliveryFate,
  RecordMessageToAgentOptions,
  RecordMessageToOwnerOptions,
} from '../contracts.ts';
import {
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason as R,
  PromptDeliveryMode,
  PromptQueueReason,
  PromptDeliveryQueued,
  PromptDeliverySuppressed,
  PromptDeliveryInjected,
  PromptDeliveryUncertain,
  PromptDeliveryStarted,
} from '../contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { require_message_content } from '../message_content.ts';
import type { Message } from './contracts.ts';
import * as controls from './controls.ts';
import { refused_row, uncertain_row, same_message, outcome_fate } from './messages.ts';
import { ConversationRecord } from '../record/contracts.ts';
import { read_next_run_choice } from '../record/data/run_choice.ts';
import { Deferred } from '../../core/deferred.ts';
import { randomUUID } from 'node:crypto';
import { leading_run_that_can_share_a_turn } from '../logic/held_line.ts';
import { contention_only_write } from './synchronization.ts';
import { isDeepStrictEqual } from 'node:util';
import { conversation_event_payload_from_canonical_json } from '../record/codec.ts';
import { sender_event } from '../record/data/sender.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

export function publish_held_prompts_changed(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  host.options.publish_frame?.(state.record.conversation_id, new HeldPromptsChangedFrame());
}

export async function send(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: SendOptions,
): Promise<PromptDeliveryFate> {
  return host.write_admission.lease('send', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    if (options.record_refusal && options.sender_message_id == null)
      throw new Error('record_refusal requires a sender_message_id');
    host.require_runtime_ownership();
    const refusal = host.admission_refusal(conversation_id);
    if (refusal !== null) throw refusal;
    const state = host.conversation_state(conversation_id);
    if (!state) return new PromptDeliveryRefused({ refusal_reason: R.no_such_conversation });
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    return own_settlement(
      state,
      send_owned(host, state, require_message_content(content), options),
    );
  });
}

export async function record_send_refusal(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  reason: R,
  detail?: string,
): Promise<void> {
  await state.lock.run(async () => {
    const rows = await host.persist(state, () =>
      host.options.store.append_events(
        state.record.conversation_id,
        [refused_row(message, message.requested_mode ?? PromptDeliveryMode.queue, reason, detail)],
        {
          recording_receipt: message.recording_receipt,
          owner_read_through_sequence: message.acknowledge_owner_on_failure
            ? message.owner_read_through_sequence
            : null,
        },
      ),
    );
    host.note_written(state, rows);
  });
}

async function send_owned(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  content: MessageContent,
  options: SendOptions,
): Promise<PromptDeliveryFate> {
  const mode = options.mode ?? PromptDeliveryMode.queue;
  const boundary = await state.lock.run(() => {
    if (options.owner_read_through_sequence != null) {
      if (!options.sender) throw new Error('this sender cannot acknowledge messages with a reply');
      if (
        options.owner_read_through_sequence < 0 ||
        options.owner_read_through_sequence > state.record.latest_sequence
      )
        throw new Error('owner read boundary is outside this conversation');
      return options.owner_read_through_sequence;
    }
    return ownerReceipt(options.sender) ? state.record.latest_sequence : null;
  });
  const message: Message = {
    requested_mode: mode,
    held_prompt_id: '',
    content,
    sender_label: options.sender_label,
    sender: options.sender ?? null,
    recipient: options.recipient ?? null,
    sender_message_id: options.sender_message_id ?? `message_${randomUUID()}`,
    sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
    snapshot_sent_at_unix_milliseconds: 0,
    selection_change: options.selection_change ?? null,
    owner_read_through_sequence: boundary,
    acknowledge_owner_on_failure:
      options.acknowledge_owner_on_failure ?? options.owner_read_through_sequence == null,
    recovery_references: options.recovery_references ?? [],
    recording_receipt: options.recording_receipt ?? null,
    record_refusal: options.record_refusal,
    queue_reason: PromptQueueReason.requested,
    delivery_uncertain: false,
    system_generated: options.sender == null,
    reconciles_sequence: options.reconciles_sequence ?? null,
    ...(options.step_decisions?.length ? { step_decisions: options.step_decisions } : {}),
  };
  const duplicate = await admit_sender(host, state, message);
  if (duplicate) {
    host.start_admission.reuse_outcome(message.sender_message_id, {
      queued: duplicate instanceof PromptDeliveryQueued,
    });
    return duplicate;
  }
  try {
    const steer_hold_reason =
      mode === PromptDeliveryMode.steer
        ? controls.active_steer_hold_reason(host, state, message)
        : null;
    const follows_queue = mode === PromptDeliveryMode.queue || steer_hold_reason !== null;
    const model =
      message.selection_change?.model ??
      (follows_queue
        ? host.options.store.start_admission_database.read(
            (sql) => read_next_run_choice(sql, state.record.conversation_id)?.model,
          )
        : null) ??
      state.record.model;
    const refusal =
      model === null
        ? null
        : host.options.delivery_model_refusal(
            state.record.backend_key,
            model,
            state.record.conversation_id,
          );
    if (refusal !== null) {
      if (message.sender !== null || message.recipient !== null)
        throw new PlannerError('validation', refusal);
      // Automatic prompts report a typed refusal to the flow that owns their outcome.
      await record_send_refusal(host, state, message, R.model_resolution_failed, refusal);
      await host.settle_automatic_ids(state, [message.sender_message_id]);
      return new PromptDeliveryRefused({ refusal_reason: R.model_resolution_failed });
    }
    const recipient_attempt = admit_recipient_delivery(
      host.options.store.start_admission_database,
      state.record.conversation_id,
      message,
      state.running_turn === null || mode === PromptDeliveryMode.send_now
        ? undefined
        : mode === PromptDeliveryMode.queue
          ? PromptQueueReason.requested
          : (steer_hold_reason ?? undefined),
    );
    state.admitted_sender_messages.get(message.sender_message_id!)?.admitted?.resolve();
    // A reader lists the accepted message until its conversation places it.
    host.publish_held_prompts_changed(state);
    release_admission_leases();
    host.start_admission.handoff(message.sender_message_id);
    await host.ensure_local_custody(state);
    // No turn can run while the machine is away, so any mode waits in order for its return.
    const fate =
      host.execution_refusal(state.record.conversation_id) !== null
        ? await state.lock.run(() => host.hold_prompt(state, message))
        : mode === PromptDeliveryMode.steer
          ? await controls.steer(host, state, message)
          : mode === PromptDeliveryMode.send_now
            ? await controls.send_now(host, state, message)
            : await host.queue(state, message);
    if (
      options.record_refusal &&
      fate instanceof PromptDeliveryRefused &&
      message.sender_message_id !== null &&
      host.options.store.sender_message_outcome(
        state.record.conversation_id,
        message.sender_message_id,
      ) === null
    ) {
      await record_send_refusal(host, state, message, fate.refusal_reason);
    }
    if (
      !message.acknowledge_owner_on_failure &&
      boundary !== null &&
      fate instanceof PromptDeliveryQueued
    ) {
      await state.lock.run(async () => {
        const record = await host.persist(state, () =>
          host.options.store.advance_owner_read_through_sequence(
            state.record.conversation_id,
            boundary,
          ),
        );
        if (record)
          state.record = new ConversationRecord({
            ...state.record,
            owner_read_through_sequence: Math.max(
              state.record.owner_read_through_sequence,
              record.owner_read_through_sequence,
            ),
          });
      });
    }
    if (
      fate instanceof PromptDeliveryRefused ||
      fate instanceof PromptDeliverySuppressed ||
      fate instanceof PromptDeliveryInjected
    )
      await host.settle_automatic_ids(state, [message.sender_message_id]);
    else if (fate instanceof PromptDeliveryUncertain) {
      if (host.start_admission.attempted([message.sender_message_id])) {
        if (message.sender_message_id !== null)
          host.start_admission.uncertain(message.sender_message_id);
      } else await host.settle_automatic_ids(state, [message.sender_message_id]);
    }
    if (fate instanceof PromptDeliveryQueued && state.phase === 'idle' && !state.dispatch_blocked)
      host.schedule_drain(state);
    finish_recipient_delivery(host.options.store.start_admission_database, recipient_attempt, fate);
    return fate;
  } catch (error) {
    await host.persist(state, () =>
      host.start_admission.failed_sender(
        host.options.store.start_admission_database,
        message.sender_message_id,
      ),
    );
    if (!is_shutdown_business_cancellation(error)) {
      const pending = host.options.store.start_admission_database.read((sql) =>
        sql.get<{ state: string }>('SELECT state FROM recipient_deliveries WHERE submission_id=?', [
          `${state.record.conversation_id}:${message.sender_message_id}`,
        ]),
      );
      if (pending && ['pending', 'dispatching'].includes(pending.state)) {
        const payload =
          pending.state === 'dispatching'
            ? uncertain_row(message, mode, 'delivery uncertain')
            : refused_row(
                message,
                mode,
                R.write_to_backend_failed,
                'Recipient delivery failed before a native prompt.',
              );
        const rows = await host.persist(state, () =>
          host.options.store.append_events(state.record.conversation_id, [payload], {
            recording_receipt: message.recording_receipt,
          }),
        );
        host.note_written(state, rows);
      }
    }
    throw error;
  } finally {
    if (message.sender_message_id !== null) {
      await state.lock.run(() => {
        const admission = state.admitted_sender_messages.get(message.sender_message_id!);
        state.admitted_sender_messages.delete(message.sender_message_id!);
        admission?.admitted?.resolve();
        admission?.settled.resolve();
      });
    }
  }
}

async function admit_sender(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<PromptDeliveryFate | null> {
  const identity = message.sender_message_id;
  if (identity === null) return null;
  while (true) {
    if (host.shutting_down) throw new DOMException('Recipient observation stopped.', 'AbortError');
    const observation = await state.lock.run(() => {
      const admission =
        state.sender_messages_being_delivered.get(identity) ??
        state.admitted_sender_messages.get(identity);
      if (admission) {
        if (!same_message(message, admission.message))
          throw new Error('sender_message_id already names a different message');
        const committing = admission.admitted !== undefined && !admission.admitted.settled;
        if (!committing) release_admission_leases();
        return {
          wait: committing ? admission.admitted!.promise : admission.settled.promise,
          fate: null,
          sequence: state.record.latest_sequence,
        };
      }
      const index = state.held_prompts.findIndex((held) => held.sender_message_id === identity);
      if (index >= 0) {
        if (!same_message(message, state.held_prompts[index], true))
          throw new Error('sender_message_id already names a different message');
        return {
          wait: null,
          fate: new PromptDeliveryQueued({ queue_position: index + 1 }),
          sequence: state.record.latest_sequence,
        };
      }
      return { wait: null, fate: null, sequence: state.record.latest_sequence };
    });
    if (observation.wait) {
      await observation.wait;
      continue;
    }
    if (observation.fate) return observation.fate;
    const outcome = host.options.store.sender_message_outcome(
      state.record.conversation_id,
      identity,
    );
    if (outcome) {
      if (!same_message(message, outcome.payload))
        throw new Error('sender_message_id already names a different message');
      return outcome_fate(outcome.payload);
    }
    const admitted = await state.lock.run(() => {
      if (
        state.record.latest_sequence !== observation.sequence ||
        state.admitted_sender_messages.has(identity) ||
        state.sender_messages_being_delivered.has(identity) ||
        state.held_prompts.some((held) => held.sender_message_id === identity)
      )
        return false;
      state.admitted_sender_messages.set(identity, {
        message,
        admitted: new Deferred<void>(),
        settled: new Deferred<void>(),
      });
      return true;
    });
    if (admitted) return null;
  }
}

export async function queue(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<PromptDeliveryFate> {
  const admission = await state.lock.run(async () => {
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    if (
      state.being_killed ||
      state.dispatch_blocked ||
      state.phase !== 'idle' ||
      state.held_prompts.length > 0 ||
      state.late_steers.size > 0
    )
      return host.hold_prompt(state, message);
    if (!host.start_admission.begin_queued([message.sender_message_id])) {
      const fate = host.hold_prompt(state, message);
      host.defer_start_drain(state);
      return fate;
    }
    return host.reserve_turn(state, false, [message.sender_message_id]);
  });
  if (admission instanceof PromptDeliveryQueued) return admission;
  return host.deliver_and_finalize(state, admission, [message], false);
}

export function hold_prompt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  position?: number,
): PromptDeliveryQueued {
  if (position === undefined) {
    const orders = host.options.store.start_admission_database.read((sql) => {
      const identities = [message, ...state.held_prompts].map(
        (held) => `${state.record.conversation_id}:${held.sender_message_id}`,
      );
      return new Map(
        sql
          .all<{ submission_id: string; delivery_order: number }>(
            `SELECT submission_id,delivery_order FROM recipient_deliveries WHERE submission_id IN (${identities.map(() => '?').join(',')})`,
            identities,
          )
          .map((row) => [row.submission_id, row.delivery_order]),
      );
    });
    const order = orders.get(`${state.record.conversation_id}:${message.sender_message_id}`);
    const later =
      order === undefined
        ? -1
        : state.held_prompts.findIndex(
            (held) =>
              (orders.get(`${state.record.conversation_id}:${held.sender_message_id}`) ?? -1) >
              order,
          );
    position = later < 0 ? state.held_prompts.length : later;
  }
  const held: Message = {
    ...message,
    // A message held again keeps the identity the queue already showed.
    held_prompt_id: message.held_prompt_id || `held_${randomUUID().replaceAll('-', '')}`,
    snapshot_sent_at_unix_milliseconds: message.held_prompt_id
      ? message.snapshot_sent_at_unix_milliseconds
      : (message.sent_at_unix_milliseconds ?? Math.floor(host.unix_time_now() * 1000)),
  };
  save_held_prompt(
    host.options.store.start_admission_database,
    state.record.conversation_id,
    held,
    position,
    state.held_prompts.map((held) => held.held_prompt_id),
  );
  host.start_admission.queue(message.sender_message_id);
  state.held_prompts.splice(position, 0, held);
  host.mark_eligible_held(state);
  host.publish_held_prompts_changed(state);
  return new PromptDeliveryQueued({ queue_position: position + 1 });
}

export function finish_held_deliveries(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  batch: readonly Message[],
): void {
  for (const message of batch) {
    if (message.sender_message_id === null) continue;
    const admission = state.sender_messages_being_delivered.get(message.sender_message_id);
    state.sender_messages_being_delivered.delete(message.sender_message_id);
    admission?.settled.resolve();
  }
}

function deprioritize_held(host: SqliteProcessConversationSystem, state: ConversationState): void {
  for (const message of state.held_prompts)
    if (!message.delivery_uncertain)
      host.start_admission.wait_if_unadmitted(message.sender_message_id);
}

export function mark_eligible_held(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (
    !['idle', 'draining'].includes(state.phase) ||
    state.dispatch_blocked ||
    state.late_steers.size ||
    state.held_prompts.some((message) => message.delivery_uncertain)
  ) {
    deprioritize_held(host, state);
    return;
  }
  const head = leading_run_that_can_share_a_turn(state.held_prompts);
  for (const message of state.held_prompts.slice(head.length))
    host.start_admission.wait_if_unadmitted(message.sender_message_id);
  host.start_admission.mark_eligible(head.map((message) => message.sender_message_id));
}

export function defer_start_drain(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (host.shutting_down || state.dispatch_blocked) return;
  host.deferred_start_conversations.add(state.record.conversation_id);
  if (host.deferred_start_timer !== null) return;
  host.deferred_start_timer = setTimeout(
    () => {
      host.deferred_start_timer = null;
      if (host.shutting_down) return;
      const pending = [...host.deferred_start_conversations].flatMap((identity) => {
        const current = host.conversations.get(identity);
        return current ? [current] : [];
      });
      host.deferred_start_conversations.clear();
      for (const current of pending) host.mark_eligible_held(current);
      pending.sort((first, second) => {
        const a = host.start_admission.priority(
          first.held_prompts.map((message) => message.sender_message_id),
        );
        const b = host.start_admission.priority(
          second.held_prompts.map((message) => message.sender_message_id),
        );
        return a[0] - b[0] || a[1] - b[1];
      });
      for (const current of pending) {
        const identity = current.record.conversation_id;
        if (
          host.deferred_start_preparing.has(identity) ||
          host.deferred_start_preparing.size >= host.start_admission.limit
        ) {
          host.defer_start_drain(current);
          continue;
        }
        host.deferred_start_preparing.add(identity);
        void own_settlement(current, host.drain_held_prompts(current))
          .finally(() => {
            host.deferred_start_preparing.delete(identity);
          })
          .catch((error) =>
            console.error(`conversation ${identity} could not retry its deferred start`, error),
          );
      }
    },
    host.start_admission.poll_delay(1) * 1000,
  );
}

export function schedule_drain(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (host.shutting_down || state.restart_retired) return;
  host.deferred_start_conversations.delete(state.record.conversation_id);
  host.mark_eligible_held(state);
  void own_settlement(state, host.drain_held_prompts(state)).catch((error) =>
    console.error(
      `conversation ${state.record.conversation_id} could not drain held prompts`,
      error,
    ),
  );
}

export async function drain_held_prompts(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): Promise<void> {
  if (host.shutting_down || state.restart_retired) return;
  await host.ensure_local_custody(state);
  if (host.options.store.blocked_local_conversations.has(state.record.conversation_id)) return;
  host.require_runtime_ownership();
  if (host.execution_refusal(state.record.conversation_id) !== null) {
    deprioritize_held(host, state);
    return;
  }
  const taken = await state.lock.run(() => {
    if (state.restart_retired) return false;
    if (
      state.being_killed ||
      state.dispatch_blocked ||
      state.phase !== 'idle' ||
      state.held_prompts.length === 0 ||
      state.held_prompts.some((held) => held.delivery_uncertain) ||
      state.late_steers.size > 0
    )
      return false;
    set_phase(state, 'draining');
    return true;
  });
  if (!taken) {
    if (state.phase !== 'draining') deprioritize_held(host, state);
    return;
  }
  while (true) {
    const next = await state.lock.run(async () => {
      if (host.shutting_down || host.execution_refusal(state.record.conversation_id) !== null) {
        set_phase(state, 'idle');
        deprioritize_held(host, state);
        return null;
      }
      if (state.being_killed || state.dispatch_blocked || state.held_prompts.length === 0) {
        set_phase(state, 'idle');
        host.mark_eligible_held(state);
        return null;
      }
      const batch = leading_run_that_can_share_a_turn(state.held_prompts);
      host.mark_eligible_held(state);
      if (!host.start_admission.begin_queued(batch.map((message) => message.sender_message_id))) {
        set_phase(state, 'idle');
        host.defer_start_drain(state);
        return null;
      }
      try {
        await host.persist(state, () =>
          host.options.store.mark_held_sender_messages_leaving_queue(
            state.record.conversation_id,
            batch.flatMap((message) =>
              message.sender_message_id ? [message.sender_message_id] : [],
            ),
          ),
        );
        for (const message of batch) {
          if (message.sender_message_id !== null)
            state.sender_messages_being_delivered.set(message.sender_message_id, {
              message,
              settled: new Deferred<void>(),
            });
        }
        state.held_prompts.splice(0, batch.length);
        host.publish_held_prompts_changed(state);
        return {
          batch,
          reservation: await host.reserve_turn(
            state,
            false,
            batch.map((message) => message.sender_message_id),
          ),
        };
      } catch (error) {
        host.finish_held_deliveries(state, batch);
        for (const message of [...batch].reverse()) {
          host.start_admission.queue(message.sender_message_id);
          if (!state.held_prompts.includes(message)) state.held_prompts.unshift(message);
        }
        set_phase(state, 'idle');
        host.mark_eligible_held(state);
        host.defer_start_drain(state);
        throw error;
      }
    });
    if (!next) return;
    const fate = await host.deliver_and_finalize(state, next.reservation, next.batch, true);
    if (fate instanceof PromptDeliveryStarted || fate instanceof PromptDeliveryUncertain) return;
  }
}

export async function record_events_transaction<T>(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  operation: (
    tx: import('../../core/database/contracts.ts').TransactionSql,
  ) => import('../record/contracts.ts').EventMutation<T>,
): Promise<T> {
  return host.write_admission.lease('save', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    const state = host.conversation_state(conversation_id);
    if (!state) throw new Error('conversation is absent');
    return own_settlement(
      state,
      state.lock.run(async () => {
        if (host.shutting_down) throw new DOMException('The operation was aborted', 'AbortError');
        const result = await contention_only_write(() =>
          host.options.store.transact_events(conversation_id, operation),
        );
        host.note_written(state, result.written);
        return result.value;
      }),
    );
  });
}

export async function record_message_to_owner(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: RecordMessageToOwnerOptions,
): Promise<void> {
  require_message_content(content);
  const state = host.conversation_state(conversation_id);
  if (!state) throw new Error('no such conversation');
  if (options.recording_receipt != null) {
    const receipt = options.recording_receipt;
    return own_settlement(
      state,
      contention_only_write(() => {
        if (host.shutting_down) throw new DOMException('The operation was aborted', 'AbortError');
        const result = host.options.store.transact_events(
          conversation_id,
          (tx) => {
            const previous =
              options.sender_message_id == null
                ? undefined
                : sender_event(tx, conversation_id, options.sender_message_id, 'ASC');
            if (previous !== undefined) {
              const payload = conversation_event_payload_from_canonical_json(
                previous.kind,
                previous.payload,
              );
              if (
                !(payload instanceof MessageToOwnerEventPayload) ||
                !isDeepStrictEqual(
                  [payload.content, payload.sender_label, payload.sender, payload.recipient],
                  [content, options.sender_label, options.sender, options.recipient],
                )
              )
                throw new Error('sender_message_id already names a different message');
              receipt.in_commit?.(tx, conversation_id, payload, null);
              return { value: undefined, payloads: [] };
            }
            return {
              value: undefined,
              payloads: [new MessageToOwnerEventPayload({ ...options, content })],
            };
          },
          { recording_receipt: receipt },
        );
        // Publish before this attempt yields, so later writes cannot overtake its event.
        host.note_written(state, result.written);
      }),
    );
  }
  return own_settlement(
    state,
    state.lock.run(async () => {
      if (options.sender_message_id != null) {
        const outcome = host.options.store.sender_message_outcome(
          conversation_id,
          options.sender_message_id,
        );
        if (outcome) {
          if (
            !(outcome.payload instanceof MessageToOwnerEventPayload) ||
            !isDeepStrictEqual(
              [
                outcome.payload.content,
                outcome.payload.sender_label,
                outcome.payload.sender,
                outcome.payload.recipient,
              ],
              [content, options.sender_label, options.sender, options.recipient],
            )
          )
            throw new Error('sender_message_id already names a different message');
          return;
        }
      }
      const rows = await host.persist(state, () =>
        host.options.store.append_events(
          conversation_id,
          [new MessageToOwnerEventPayload({ ...options, content })],
          { recording_receipt: options.recording_receipt },
        ),
      );
      host.note_written(state, rows);
    }),
  );
}

/** The sender's record of a message to another agent. Delivery already happened elsewhere. */
export async function record_message_to_agent(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: RecordMessageToAgentOptions,
): Promise<void> {
  require_message_content(content);
  const state = host.conversation_state(conversation_id);
  if (!state) throw new Error('no such conversation');
  return own_settlement(
    state,
    state.lock.run(async () => {
      const rows = await host.persist(state, () =>
        host.options.store.append_events(conversation_id, [
          new MessageToAgentEventPayload({ ...options, content }),
        ]),
      );
      host.note_written(state, rows);
    }),
  );
}
