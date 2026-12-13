/** Native events share the command owner's asks and one durable publication door. */
import {
  AgentTurnStarted,
  ToolCallStarted,
  ToolCallProgress,
  ToolCallFinished,
  UserInputFailed,
  PermissionAskRaised,
  UserInputRequested,
  TurnEnded,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  BackendStreamEnded,
  NativeTimersReported,
} from '../../../conversation/backends/contracts.ts';
import type {
  BackendEventSink,
  BackendEventValue,
} from '../../../conversation/backends/contracts.ts';
import { as_object, encode_backend_event, ExecutorValidationError } from '../../protocol.ts';
import type { ChildReference, TurnToken } from '../../wire.generated.ts';
import type {
  MachineEventsDependencies,
  MachineRunnerEventsContract,
} from './lifecycle_contracts.ts';
import { bounded_detail, same_wire } from './logic/outcomes.ts';
import { randomUUID } from 'node:crypto';
import { decode_value } from '../../protocol.ts';
import { same_reference } from '../../child_reference.ts';

function bounded_event(event: BackendEventValue): BackendEventValue {
  if (
    (event instanceof ToolCallStarted ||
      event instanceof ToolCallProgress ||
      event instanceof ToolCallFinished ||
      event instanceof UserInputFailed) &&
    event.detail !== null
  )
    return Reflect.construct(Object.getPrototypeOf(event).constructor, [
      { ...event, detail: bounded_detail(event.detail) },
    ]) as BackendEventValue;
  return event;
}
export class MachineRunnerEvents implements MachineRunnerEventsContract {
  private readonly dependencies: MachineEventsDependencies;
  constructor(dependencies: MachineEventsDependencies) {
    this.dependencies = dependencies;
  }
  event_sink(reference: ChildReference): BackendEventSink {
    return {
      start_agent_turn: async (reason, signal, options) => {
        // Older homes cannot decode this event. Keep their native reader unblocked.
        if (this.dependencies.supports_agent_turns?.() !== true) return null;
        const confirm = this.dependencies.confirm_agent_turn;
        if (confirm === undefined)
          throw new ExecutorValidationError('agent turn receipt channel is unavailable');
        const child = this.dependencies.native_children.get(reference.child_id);
        if (child === null || !same_reference(child.reference, reference)) return null;
        if (child.pending_agent_turn != null) return child.pending_agent_turn.promise;
        const cancelled = new AbortController();
        const abort = () => cancelled.abort();
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) cancelled.abort();
        const promise = this.dependencies.sources.source_work(reference, async () => {
          if (cancelled.signal.aborted) return null;
          const submission_id = randomUUID();
          // Register before publication: ordinary event receipts leave no spool row.
          const receipt = confirm(submission_id, cancelled.signal);
          // Publication can fail before the waiter settles. Retain its rejection now.
          void receipt.catch(() => {});
          try {
            const native_timer =
              options?.native_timer === true &&
              this.dependencies.supports_native_timers?.() === true;
            const [method, arguments_] = encode_backend_event(
              new AgentTurnStarted({ reason, native_timer }),
            );
            await this.dependencies.publication.add({
              submission_id,
              conversation_id: reference.conversation_id,
              kind: 'backend_event',
              payload: as_object(
                { child: reference, method, turn: null, arguments: arguments_ },
                'BackendEvent',
              ),
            });
            const accepted = await receipt;
            if (
              cancelled.signal.aborted ||
              accepted === null ||
              accepted.result.applied !== true ||
              accepted.result.turn == null
            )
              return null;
            const token = decode_value(accepted.result.turn, 'TurnToken');
            const current = this.dependencies.native_children.get(reference.child_id);
            if (current !== child || !same_reference(current.reference, reference)) return null;
            child.active_turn = token;
            return token;
          } finally {
            cancelled.abort();
            await receipt.catch(() => {});
          }
        });
        const pending = { promise, cancelled };
        child.pending_agent_turn = pending;
        try {
          return await promise;
        } finally {
          signal?.removeEventListener('abort', abort);
          if (child.pending_agent_turn === pending) child.pending_agent_turn = null;
        }
      },
      admits_native_timers: () =>
        this.dependencies.supports_agent_turns?.() === true &&
        this.dependencies.supports_native_timers?.() === true,
      report: async (turn, input) => {
        // An older home cannot decode it, and keeps its previous idle policy.
        if (
          input instanceof NativeTimersReported &&
          this.dependencies.supports_native_timers?.() !== true
        )
          return;
        const event = bounded_event(input);
        // All events share the outbox sequence. A server pause cannot discard deltas
        // or let completed output overtake the tool progress that precedes it.
        await this.report_event(reference, turn, event);
      },
    };
  }
  report_event(
    reference: ChildReference,
    turn: TurnToken | null,
    event: BackendEventValue,
  ): Promise<void> {
    return this.dependencies.sources.source_work(
      reference,
      () => this.publish(reference, turn, event),
      { final_event: true },
    );
  }
  private async publish(
    reference: ChildReference,
    turn: TurnToken | null,
    event: BackendEventValue,
  ): Promise<void> {
    const child = this.dependencies.native_children.get(reference.child_id);
    if (child === null || !same_reference(child.reference, reference))
      throw new ExecutorValidationError('event from unknown child');
    const state = this.dependencies.state;
    if (event instanceof PermissionAskRaised) {
      if (turn === null) throw new ExecutorValidationError('permission ask lacks turn');
      state.install({ child: reference, turn, ask_id: event.ask.ask_id, kind: 'permission' });
    } else if (event instanceof UserInputRequested) {
      if (turn === null) throw new ExecutorValidationError('user input request lacks turn');
      state.install({
        child: reference,
        turn,
        ask_id: event.request.request_id,
        kind: 'user_input',
      });
    } else if (event instanceof ToolCallStarted) child.open_tool_calls.add(event.tool_call_id);
    else if (event instanceof ToolCallFinished) child.open_tool_calls.delete(event.tool_call_id);
    else if (event instanceof TurnEnded) {
      if (
        child.active_turn === null
          ? turn === null
          : turn !== null && same_wire(child.active_turn, turn, 'TurnToken')
      ) {
        child.active_turn = null;
        state.clear(reference);
        child.open_tool_calls.clear();
      }
    } else if (event instanceof BackgroundTaskStarted) child.background_task_ids.add(event.task_id);
    else if (event instanceof BackgroundTaskEnded) child.background_task_ids.delete(event.task_id);
    else if (event instanceof BackendStreamEnded) child.background_task_ids.clear();
    const [method, arguments_] = encode_backend_event(event);
    const files_can_differ =
      method === 'agent_message_completed' ||
      method === 'tool_call_finished' ||
      method === 'turn_ended';
    await this.dependencies.publication.add(
      {
        conversation_id: reference.conversation_id,
        kind: 'backend_event',
        payload: as_object(
          { child: reference, method, turn, arguments: arguments_ },
          'BackendEvent',
        ),
      },
      files_can_differ ? { owner: child.owner } : undefined,
    );
  }
}
