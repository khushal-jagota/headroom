/** Local backend news, serialized behind accepted prompt and steer receipts. */
import {
  AgentTurnStarted,
  BackendStreamEnded,
  BackgroundTaskEnded,
  BackgroundTaskStarted,
  ComposerCatalogReported,
  NativeTimersReported,
  SystemNoticeReported,
  PermissionAskRaised,
  TurnEnded,
  UserInputRequested,
  VendorSessionCursorRebound,
  AgentMessageDelta,
  ModelThinkingHappened,
  ToolCallProgress,
} from '../backends/contracts.ts';
import type {
  BackendChild,
  BackendEventSink,
  BackendEventValue,
  TurnToken,
} from '../backends/contracts.ts';
import { new_running_turn } from './delivery.ts';
import {
  PermissionAskedEventPayload,
  AgentTurnStartedEventPayload,
  BackgroundTaskStartedEventPayload,
  BackgroundTaskEndedEventPayload,
} from '../events.ts';
import { LifecycleOperation as O, LifecycleStatus as S } from '../record/lifecycle.ts';
import { ConversationRecord } from '../record/contracts.ts';
import { LifecycleKind as K } from '../record/lifecycle.ts';
import { interpret_backend_event, is_late_turn_event } from '../logic/backend_events.ts';
import type { InterpretedBackendEvent } from '../logic/backend_events.ts';
import type { AcceptedRecordEvent, RecordCommitParticipant } from '../record/contracts.ts';
import type { JsonObject } from '../../executor/wire.generated.ts';
import type { RuntimeMutation, CoreBackendEventSink } from './contracts.ts';
import { field_mutation, RemoteEventPrediction } from './save_attempt.ts';
import { acquire_after_steers } from './synchronization.ts';
import {
  cancel_no_turn_fallback,
  turn_is_maintenance,
  same_turn,
  set_phase,
  own_settlement,
} from './state.ts';
import type { ConversationState } from './state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import {
  BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
  MODEL_THINKING_PULSE_INTERVAL_SECONDS,
} from './configuration.ts';
import { tell_agent_about_lost_background_tasks, TIMER_RUN_STOPPED_NOTICE } from './maintenance.ts';
import { randomUUID } from 'node:crypto';
import { observe_promise } from '../../core/promise_observer.ts';
import { AnswerFate } from '../contracts.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import type { ConversationLiveTailFrame } from '../events.ts';
import { AgentMessageDeltaFrame, ToolCallProgressFrame, ModelThinkingFrame } from '../events.ts';
import { same_reference } from '../../executor/child_reference.ts';
import type { ChildReference } from '../backends/contracts.ts';

export function standard_error_tail(value: string | null): string | null {
  return value === null
    ? null
    : Array.from(value).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS).join('');
}

export async function take_backend_event(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken | null,
  event: BackendEventValue,
  expected_sink?: BackendEventSink,
): Promise<boolean> {
  const accepted = await take_backend_event_with_receipt(host, state, token, event, {
    expected_sink,
  });
  return accepted.taken && accepted.result.applied === true;
}
export async function take_backend_event_with_receipt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken | null,
  event: BackendEventValue,
  options: {
    expected_sink?: BackendEventSink;
    in_commit?: RecordCommitParticipant<JsonObject>;
    retry_later_at?: number;
    signal?: AbortSignal;
    refused_prompt_child?: ChildReference;
  } = {},
): Promise<AcceptedRecordEvent<JsonObject>> {
  // The reserved delivery owns a definite refusal. Receipt of its synthetic ending
  // must not wait for the delivery, which can itself wait for child stop proof.
  if (
    options.refused_prompt_child &&
    options.in_commit &&
    event instanceof TurnEnded &&
    event.ending === 'failed'
  ) {
    const lease = await acquire_after_steers(state, options.retry_later_at);
    try {
      if (
        state.reserved_turn !== null &&
        same_turn(state.reserved_turn.token, token) &&
        same_reference(state.retained_child_reference, options.refused_prompt_child)
      ) {
        return await host.persist(state, () =>
          host.options.store.commit_backend_event<JsonObject>(
            () => ({ result: { applied: false }, written: [] }),
            options.in_commit!,
          ),
        );
      }
    } finally {
      lease.release();
    }
  }
  await host.wait_for_reservation(state, token, options.retry_later_at);
  const lease = await acquire_after_steers(state, options.retry_later_at);
  let accepted: AcceptedRecordEvent<JsonObject> = {
    result: { applied: false },
    taken: false,
    written: [],
  };
  let drain = false;
  let applied = false;
  let broken_child: BackendChild | null = null;
  let lost_background_tasks: readonly string[] = [];
  let dangerous_mode_answer: { ask_id: string; option_id: string } | null = null;
  const background_task_news =
    event instanceof BackgroundTaskStarted ||
    event instanceof BackgroundTaskEnded ||
    event instanceof BackendStreamEnded;
  try {
    if (host.shutting_down || options.signal?.aborted) return accepted;
    if (event instanceof AgentTurnStarted) {
      const current_child =
        token === null &&
        !state.being_killed &&
        !state.dispatch_blocked &&
        state.interrupted_session === null &&
        (options.expected_sink === undefined || state.child_event_sink === options.expected_sink);
      const can_start =
        current_child &&
        state.phase === 'idle' &&
        state.running_turn === null &&
        state.reserved_turn === null;
      let started: TurnToken | null = null;
      let timer_run_stopped_by_other_turn = false;
      const result = await host.persist(state, () =>
        host.options.store.commit_backend_event<JsonObject>((tx) => {
          // A timer turn is Panels-permitted work, so the Ticket rule applies to it.
          const rule_refuses_timer =
            event.native_timer &&
            host.options.store.native_timer_turn_refusal(tx, state.record.conversation_id) !== null;
          // The driver stops a refused timer run. Only another turn stood in its way.
          timer_run_stopped_by_other_turn =
            event.native_timer && current_child && !can_start && !rule_refuses_timer;
          if (!can_start || rule_refuses_timer)
            return { result: { applied: false, turn: null }, written: [] };
          const number = host.options.store.reserve_turn_number_in_transaction(
            tx,
            state.record.conversation_id,
          );
          started = { conversation_id: state.record.conversation_id, turn_number: number };
          const written = host.options.store.append_in_transaction(
            tx,
            state.record.conversation_id,
            [new AgentTurnStartedEventPayload({ turn_number: number, reason: event.reason })],
            {
              agent_activity: true,
              lifecycle: [
                {
                  kind: K.turn,
                  identity: String(number),
                  turn_number: number,
                  operation: O.turn,
                  status: S.running,
                  provider_identity: null,
                },
              ],
            },
          );
          return { result: { applied: true, turn: { ...started } }, written };
        }, options.in_commit ?? null),
      );
      if (result.taken && started !== null) {
        state.running_turn = new_running_turn({
          token: started,
          automatic_compaction: false,
          automatic_notice: false,
          memory_notice_only: false,
        });
        state.model_thinking_shown_at_monotonic = 0;
        set_phase(state, 'running');
        const last = result.written.at(-1);
        if (last)
          state.record = new ConversationRecord({
            ...state.record,
            latest_agent_activity_at: last.created_at,
            latest_agent_activity_sequence: last.sequence,
          });
        host.note_written(state, result.written);
        host.options.publish_status_changed?.(state.record.conversation_id);
        host.options.emit_change?.();
      }
      if (result.taken && timer_run_stopped_by_other_turn)
        host.agent_notices.enqueue(state, 'native-timer-stopped', TIMER_RUN_STOPPED_NOTICE);
      return result;
    }
    const running = state.running_turn;
    const session =
      token === null &&
      (background_task_news ||
        event instanceof NativeTimersReported ||
        event instanceof VendorSessionCursorRebound ||
        event instanceof ComposerCatalogReported ||
        event instanceof SystemNoticeReported);
    let live =
      session ||
      (running !== null &&
        same_turn(running.token, token) &&
        !running.ended &&
        !running.ending_is_the_cores);
    if (
      (options.expected_sink !== undefined && state.child_event_sink !== options.expected_sink) ||
      (running?.callbacks_revoked &&
        (event instanceof PermissionAskRaised || event instanceof UserInputRequested))
    ) {
      live = false;
    }
    // The core ended this turn when its real ending was late. Closing events still belong to it.
    const late = !live && is_late_turn_event(event) && same_turn(state.late_events_turn, token);
    const agent_acted = live && token !== null;
    if (agent_acted) {
      await host.accept_automatic_start(state, token!);
    }
    let interpreted: InterpretedBackendEvent =
      live || late
        ? interpret_backend_event(
            token,
            event,
            running,
            event instanceof TurnEnded
              ? host.options.store.lifecycle_facts(state.record.conversation_id)
              : [],
            event instanceof PermissionAskRaised && (host.options.dangerous_mode?.() ?? false),
          )
        : {
            payloads: [],
            lifecycle: [],
            predicted: null,
            compacted: false,
            compaction_result: null,
          };
    if (
      interpreted.lifecycle.length > 0 &&
      (event instanceof PermissionAskRaised || event instanceof UserInputRequested)
    ) {
      const identity = interpreted.lifecycle[0].identity;
      if (
        host.options.store
          .lifecycle_facts(state.record.conversation_id)
          .some((fact) => fact.kind === K.request && fact.identity === identity)
      ) {
        live = false;
        interpreted = {
          payloads: [],
          lifecycle: [],
          predicted: null,
          compacted: false,
          compaction_result: null,
        };
      }
    }
    if (!live && !late && options.in_commit === undefined) {
      // The core may have ended the turn itself; a child that broke meanwhile is still broken.
      // While another turn runs on the child, that turn's own ending reports it.
      const current = state.running_turn;
      if (current === null || current.ended || current.ending_is_the_cores)
        broken_child = quarantine_broken_local_child(host, state, event, options);
      return accepted;
    }
    const predicted = interpreted.predicted;
    const mutations: RuntimeMutation[] = [];
    if (predicted) {
      mutations.push(field_mutation(state, 'running_turn', predicted.ended ? null : predicted));
      if (predicted.ended) {
        mutations.push(field_mutation(state, 'last_ended_turn_token', predicted.token));
        mutations.push(
          field_mutation(
            state,
            'last_ended_turn_was_automatic_compaction',
            predicted.automatic_compaction,
          ),
        );
      }
    }
    const prediction = new RemoteEventPrediction(mutations);
    let ended_task_description: string | null = null;
    const compaction_confirmed =
      interpreted.compacted ||
      (event instanceof TurnEnded && running?.compaction_confirmed === true);
    const working_turn_compaction_confirmed =
      compaction_confirmed && running !== null && !running.automatic_compaction;
    const result = await host.persist(
      state,
      () =>
        host.options.store.commit_backend_event<JsonObject>(
          (tx) => {
            const conversation_id = state.record.conversation_id;
            let written = host.options.store.append_in_transaction(
              tx,
              conversation_id,
              interpreted.payloads,
              {
                lifecycle: interpreted.lifecycle,
                agent_activity:
                  interpreted.payloads.length > 0 &&
                  !interpreted.compacted &&
                  running !== null &&
                  !turn_is_maintenance(running),
                automatic_compaction_confirmed: compaction_confirmed,
                working_turn_compaction_confirmed,
                automatic_compaction_result: interpreted.compaction_result,
              },
            );
            if (live && event instanceof VendorSessionCursorRebound) {
              host.options.store.update_session_in_transaction(tx, conversation_id, {
                vendor_session_cursor: event.vendor_session_cursor,
              });
            } else if (live && event instanceof ComposerCatalogReported) {
              host.options.store.update_session_in_transaction(tx, conversation_id, {
                composer_catalog: event.composer_catalog,
              });
            } else if (live && event instanceof BackgroundTaskStarted) {
              host.options.store.record_background_task_started_in_transaction(
                tx,
                conversation_id,
                event.task_id,
                event.task_description,
              );
            } else if (live && event instanceof BackgroundTaskEnded) {
              ended_task_description =
                host.options.store.record_background_task_ended_in_transaction(
                  tx,
                  conversation_id,
                  event.task_id,
                );
            } else if (live && event instanceof NativeTimersReported) {
              if (event.timers_can_fire)
                host.options.store.reserve_native_timer_slot_in_transaction(tx, conversation_id);
              else host.options.store.release_native_timer_slot_in_transaction(tx, conversation_id);
            } else if (live && event instanceof BackendStreamEnded) {
              host.options.store.release_native_timer_slot_in_transaction(tx, conversation_id);
              lost_background_tasks = [
                ...(agent_acted
                  ? []
                  : state.background_tasks_stopped_since_the_agent_last_acted.values()),
                ...host.options.store.take_background_tasks_in_transaction(tx, conversation_id),
              ];
            }
            if (live && event instanceof BackgroundTaskStarted)
              written = [
                ...written,
                ...host.options.store.append_in_transaction(tx, conversation_id, [
                  new BackgroundTaskStartedEventPayload(event),
                ]),
              ];
            if (live && event instanceof BackgroundTaskEnded && ended_task_description !== null)
              written = [
                ...written,
                ...host.options.store.append_in_transaction(tx, conversation_id, [
                  new BackgroundTaskEndedEventPayload({
                    ...event,
                    task_description: ended_task_description,
                  }),
                ]),
              ];
            return { result: { applied: live || late }, written };
          },
          options.in_commit === undefined
            ? null
            : (tx, take) => {
                const outcome = options.in_commit!(tx, take);
                if (!outcome.taken) prediction.rollback();
                return outcome;
              },
          { always_announce: live && background_task_news },
        ),
      mutations.length > 0 ? [prediction] : [],
      options.retry_later_at,
    );
    accepted = result;
    if (!result.taken) return result;
    applied = true;
    const asked = interpreted.payloads[0];
    if (asked instanceof PermissionAskedEventPayload && asked.dangerous_mode_option_id !== null)
      dangerous_mode_answer = { ask_id: asked.ask_id, option_id: asked.dangerous_mode_option_id };
    if (agent_acted) state.background_tasks_stopped_since_the_agent_last_acted.clear();
    host.note_written(state, result.written);
    if (
      live &&
      token !== null &&
      (event instanceof AgentMessageDelta ||
        event instanceof ModelThinkingHappened ||
        event instanceof ToolCallProgress)
    )
      // Durable transport receipts deduplicate replay. The frame remains transient,
      // as it does for local children, and only the committed first intake emits it.
      publish_live(host, state, token, event);
    if (live && event instanceof VendorSessionCursorRebound) {
      state.record = new ConversationRecord({
        ...state.record,
        vendor_session_cursor: event.vendor_session_cursor,
      });
    } else if (live && event instanceof ComposerCatalogReported) {
      state.record = new ConversationRecord({
        ...state.record,
        composer_catalog: event.composer_catalog,
      });
    } else if (live && background_task_news) {
      if (event instanceof BackgroundTaskEnded) {
        if (
          ended_task_description !== null &&
          BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN.has(event.task_status) &&
          !host.options.backend_registry.require_live(state.record.backend_key).capabilities.turns
            .wakesOnBackgroundCompletion
        )
          host.agent_notices.enqueue_background_tasks(state, [ended_task_description], true);
        if (
          ended_task_description !== null &&
          !BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN.has(event.task_status)
        ) {
          state.background_tasks_stopped_since_the_agent_last_acted.set(
            event.task_id,
            ended_task_description,
          );
        }
      } else if (event instanceof BackendStreamEnded) {
        state.background_tasks_stopped_since_the_agent_last_acted.clear();
      }
      host.options.publish_status_changed?.(state.record.conversation_id);
    }
    if (result.written.length > 0) {
      // The saved record owns activity time and the compaction marks. Memory reads it back.
      state.record =
        host.options.store.read_conversation(state.record.conversation_id) ?? state.record;
    }
    if (predicted?.ended) {
      cancel_no_turn_fallback(state);
      set_phase(state, 'idle');
      host.options.emit_change?.();
      drain = true;
    }
    broken_child = quarantine_broken_local_child(host, state, event, options);
    if (broken_child !== null) drain = false;
    if (live && event instanceof TurnEnded && event.ending === 'failed') {
      const sequence = result.written.at(-1)?.sequence ?? null;
      console.error(
        `conversation turn failed conversation_id=${state.record.conversation_id} ` +
          `backend=${state.record.backend_key} sequence=${sequence} ` +
          `error=${JSON.stringify(event.error_summary)} ` +
          `standard_error_tail=${JSON.stringify(standard_error_tail(event.standard_error_tail))}`,
      );
    }
  } finally {
    lease.release();
    // Stop outside the lease, so a long stop does not block the conversation's other work.
    if (broken_child !== null) retire_broken_local_child(host, state, broken_child);
  }
  if (applied) tell_agent_about_lost_background_tasks(host, state, lost_background_tasks);
  if (dangerous_mode_answer !== null) answer_by_dangerous_mode(host, state, dangerous_mode_answer);
  if (drain) host.schedule_drain(state);
  return accepted;
}

/** The ask was recorded with Dangerous mode's choice. Answer it after this event's lease. */
function answer_by_dangerous_mode(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  answer: { ask_id: string; option_id: string },
): void {
  const conversation_id = state.record.conversation_id;
  void host
    .answer_permission_ask(conversation_id, answer.ask_id, answer.option_id, null, {
      answered_by_dangerous_mode: true,
    })
    .then((fate) => {
      if (fate === AnswerFate.refused)
        console.error(
          `dangerous mode answer refused conversation_id=${conversation_id} ask_id=${answer.ask_id}`,
        );
    })
    .catch((error: unknown) =>
      console.error(
        `dangerous mode answer failed conversation_id=${conversation_id} ask_id=${answer.ask_id}`,
        error,
      ),
    );
}

/** Rule 4: a broken local child takes no further prompt. Hold new work until it is stopped.
 * A stop already under way owns the child, so this never starts a second one. */
function quarantine_broken_local_child(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  event: BackendEventValue,
  options: { expected_sink?: BackendEventSink; in_commit?: unknown },
): BackendChild | null {
  if (
    options.in_commit !== undefined ||
    !(event instanceof TurnEnded) ||
    event.child_disposition !== 'broken' ||
    options.expected_sink === undefined ||
    state.child_event_sink !== options.expected_sink ||
    state.child === null ||
    state.child.stop_outside_lock ||
    state.being_killed ||
    host.child_stop_ownership.has(state.child)
  )
    return null;
  state.child_is_quarantined = true;
  return state.child;
}

function retire_broken_local_child(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
): void {
  void own_settlement(state, host.discard_child(state, child))
    .then(() => host.schedule_drain(state))
    .catch((error: unknown) =>
      console.error(
        `conversation ${state.record.conversation_id} could not retire its broken child`,
        error,
      ),
    );
}

export function make_sink(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): CoreBackendEventSink {
  const generation = randomUUID().replaceAll('-', '');
  const sink: CoreBackendEventSink = {
    generation,
    admits_native_timers: () => true,
    start_agent_turn: (reason, cancellation, options) => {
      const signal =
        cancellation === undefined
          ? host.shutdown_signal
          : AbortSignal.any([host.shutdown_signal, cancellation]);
      if (signal.aborted) return Promise.resolve(null);
      const result = Promise.withResolvers<TurnToken | null>();
      // Take a FIFO position now, rather than waiting for later pump work as well.
      enqueue_backend_event(host, state, async () => {
        if (signal.aborted) {
          result.resolve(null);
          return;
        }
        try {
          const accepted = await take_backend_event_with_receipt(
            host,
            state,
            null,
            new AgentTurnStarted({ reason, native_timer: options?.native_timer === true }),
            { expected_sink: sink, signal },
          );
          result.resolve(
            accepted.result.applied === true
              ? (accepted.result.turn as unknown as TurnToken)
              : null,
          );
        } catch (error) {
          if (signal.aborted && is_shutdown_business_cancellation(error)) {
            result.resolve(null);
            return;
          }
          result.reject(error);
          throw error;
        }
      });
      return own_settlement(
        state,
        (async () => {
          const observed = await observe_promise(result.promise, signal);
          return observed.completed ? observed.value : null;
        })(),
      );
    },
    report: (token, event) =>
      own_settlement(
        state,
        (async () => {
          if (host.shutting_down || state.child_event_sink !== sink) return;
          if (
            token !== null &&
            same_turn(state.running_turn?.token ?? null, token) &&
            !state.running_turn?.ended
          )
            await host.accept_automatic_start(state, token);
          if (
            event instanceof AgentMessageDelta ||
            event instanceof ModelThinkingHappened ||
            event instanceof ToolCallProgress
          ) {
            if (token === null) return;
            const show = async () => {
              await host.wait_for_reservation(state, token);
              if (
                state.child_event_sink === sink &&
                same_turn(state.running_turn?.token ?? null, token) &&
                !state.running_turn?.ended
              ) {
                await host.accept_automatic_start(state, token);
                publish_live(host, state, token, event);
              }
            };
            if (state.reserved_turn) enqueue_backend_event(host, state, show);
            else publish_live(host, state, token, event);
            return;
          }
          enqueue_backend_event(host, state, async () => {
            await host.take_local_backend_event(state, token, event, sink);
          });
        })().catch((error: unknown) => {
          state.backend_event_failures += 1;
          throw error;
        }),
      ),
  };
  return sink;
}

function publish_live(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken,
  event: AgentMessageDelta | ModelThinkingHappened | ToolCallProgress,
): void {
  if (host.shutting_down || !same_turn(state.running_turn?.token ?? null, token)) return;
  host.options.require_runtime_ownership?.();
  let frame: ConversationLiveTailFrame;
  if (event instanceof AgentMessageDelta) frame = new AgentMessageDeltaFrame(event);
  else if (event instanceof ToolCallProgress) frame = new ToolCallProgressFrame(event);
  else {
    const now = host.monotonic_now();
    if (now - state.model_thinking_shown_at_monotonic < MODEL_THINKING_PULSE_INTERVAL_SECONDS)
      return;
    state.model_thinking_shown_at_monotonic = now;
    frame = new ModelThinkingFrame();
  }
  host.options.publish_frame?.(state.record.conversation_id, frame);
}

function enqueue_backend_event(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  event: () => Promise<void>,
): void {
  state.backend_events.push(event);
  if (state.backend_event_pump !== null || host.shutting_down) return;
  const pump = async () => {
    try {
      while (state.backend_events.length > 0 && !host.shutting_down) {
        const take = state.backend_events.shift()!;
        try {
          await take();
        } catch (error) {
          state.backend_event_failures += 1;
          console.error(
            `conversation ${state.record.conversation_id} could not take in a backend event`,
            error,
          );
        }
      }
    } finally {
      state.backend_event_pump = null;
    }
  };
  // Start after assignment, so a synchronous event cannot clear then overwrite the pump.
  state.backend_event_pump = Promise.resolve().then(pump);
}
