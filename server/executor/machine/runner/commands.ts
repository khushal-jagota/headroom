import { CommandSettlementReason } from '../../contracts.ts';
/** Native effects stay under the retained child lock. Exact retirement belongs to its owner. */
import { same_reference } from '../../child_reference.ts';
import {
  BackendPromptRejected,
  BackendSpawnFailed,
  BackendSteerAccepted,
  BackendSteerRefused,
  PromptWriteRefused,
} from '../../../conversation/backends/contracts.ts';
import type { TurnToken as NativeTurn } from '../../../conversation/backends/contracts.ts';
import { UserInputAnswer } from '../../../conversation/events.ts';
import { recorded_failure_detail } from '../../../conversation/logic/backend_events.ts';
import { as_object, ExecutorValidationError } from '../../protocol.ts';
import { native_message_content as native_content } from '../../backend_events.ts';
import type {
  AskReference,
  ChildCommand,
  CommandOutcome,
  DurableAnswer,
  JsonObject,
  TurnToken,
} from '../../wire.generated.ts';
import { MachineChildAdmissionRefused } from './contracts.ts';
import type { MachineRunningChild } from './contracts.ts';
import type { MachineCommandDependencies, MachineCommandWork } from './command_contracts.ts';
import { selection_change_from_wire } from '../../../conversation/logic/run_choice.ts';
import { CHILD_START_FAILED, outcome, outcome_detail, same_wire } from './logic/outcomes.ts';

function native_turn(child: MachineRunningChild, token: TurnToken): NativeTurn {
  return (
    child.active_turn !== null && same_wire(child.active_turn, token, 'TurnToken')
      ? child.active_turn
      : token
  ) as NativeTurn;
}
function check_answer(
  dependencies: MachineCommandDependencies,
  child: MachineRunningChild,
  answer: DurableAnswer | null | undefined,
): void {
  if (answer == null) return;
  if (child.active_turn !== null && !same_wire(child.active_turn, answer.ask.turn, 'TurnToken'))
    throw new MachineChildAdmissionRefused('answer turn is no longer active');
  const current = dependencies.asks.get(child.reference, answer.ask.ask_id);
  if (current === null || !same_wire(current, answer.ask, 'AskReference'))
    throw new MachineChildAdmissionRefused(
      answer.ask.kind === 'permission'
        ? 'permission callback is gone'
        : 'user input callback is gone',
    );
}
function answer_application(
  dependencies: MachineCommandDependencies,
  command: ChildCommand,
  ask: AskReference | null,
): JsonObject {
  return ask === null
    ? {}
    : {
        answer_application: as_object(
          {
            answer_id: command.command_id,
            ask,
            applied_at_mac_ms: dependencies.now_ms(),
          },
          'AnswerApplication',
        ),
      };
}
async function invoke(
  dependencies: MachineCommandDependencies,
  child: MachineRunningChild,
  command: ChildCommand,
  invoking: () => void,
): Promise<JsonObject> {
  const args = command.arguments;
  switch (args.kind) {
    case 'write_prompt': {
      if (dependencies.state.admission_stopped)
        throw new MachineChildAdmissionRefused('executor is quiescing');
      const sender_message_count = args.sender_message_count!;
      const selection_change = selection_change_from_wire(args, child);
      const previous = child.active_turn;
      const turn = command.turn!;
      invoking();
      child.active_turn = turn;
      try {
        const result = await child.native.write_prompt(
          turn as NativeTurn,
          native_content(args.content),
          {
            sender_label: args.sender_label,
            sender_content: native_content(args.sender_content),
            sender_message_count,
            mode: args.mode,
            selection_change,
            automatic_compaction: args.automatic_compaction,
          },
        );
        if (selection_change !== null) {
          child.model = selection_change.model;
          child.reasoning_effort = selection_change.reasoning_effort;
        }
        return {
          kind: 'prompt_accepted',
          composed_content_delivered: result.composed_content_delivered,
          agent_acceptance_proven: result.agent_acceptance_proven,
        };
      } catch (error) {
        if (error instanceof BackendPromptRejected || error instanceof PromptWriteRefused)
          child.active_turn = previous;
        throw error;
      }
    }
    case 'steer': {
      if (dependencies.state.admission_stopped)
        throw new MachineChildAdmissionRefused('executor is quiescing');
      invoking();
      const result = await child.native.steer(
        native_turn(child, command.turn!),
        native_content(args.content),
        {
          sender_content: args.sender_content == null ? null : native_content(args.sender_content),
          sender_label: args.sender_label,
        },
      );
      if (result instanceof BackendSteerRefused)
        // The backend's own text, redacted and capped, so the VPS logs it like a local refusal.
        return {
          kind: 'steer_refused',
          refusal_reason: result.refusal_reason,
          refusal_detail: recorded_failure_detail(result.refusal_detail),
        };
      return {
        kind: result instanceof BackendSteerAccepted ? 'steer_accepted' : 'steer_uncertain',
        composed_content_delivered: result.composed_content_delivered,
      };
    }
    case 'cancel_running_turn': {
      invoking();
      const stop = await child.native.cancel_running_turn();
      const result = typeof stop === 'object' ? await stop.completion : stop;
      if (result === 'unconfirmed' && child.native.process_session_identity)
        return {
          cancellation: result,
          process_session_identity: child.native.process_session_identity,
        };
      return typeof result === 'string' ? { cancellation: result } : {};
    }
    case 'answer_permission_ask':
      check_answer(dependencies, child, args.answer);
      invoking();
      await child.native.answer_permission_ask(args.ask_id, args.option_id);
      return answer_application(
        dependencies,
        command,
        dependencies.asks.take(child.reference, args.ask_id),
      );
    case 'answer_user_input':
      check_answer(dependencies, child, args.answer);
      invoking();
      await child.native.answer_user_input(
        args.request_id,
        args.answers.map(
          (answer) =>
            new UserInputAnswer({
              ...answer,
              attachments: native_content(
                answer.attachments ?? [],
              ) as UserInputAnswer['attachments'],
            }),
        ),
      );
      return answer_application(
        dependencies,
        command,
        dependencies.asks.take(child.reference, args.request_id),
      );
    default:
      throw new ExecutorValidationError('unsupported child command');
  }
}

export async function dispatch_command(
  dependencies: MachineCommandDependencies,
  command: ChildCommand,
  start_failed: ReadonlyMap<string, CommandOutcome>,
  work: MachineCommandWork,
  invoking: () => void,
) {
  if (command.child.executor_incarnation !== dependencies.incarnation)
    return outcome(command, 'refused', { reason: 'incarnation_gone' });
  if (command.arguments.kind === 'recheck_cleanup') {
    const result = await dependencies.recheck_cleanup(
      command.arguments.source,
      command.arguments.ticket_id,
    );
    return outcome(command, result.source_available ? 'succeeded' : 'uncertain', {
      complete: result.complete,
      reason: result.reason,
    });
  }
  if (command.operation === 'stop') return dependencies.stop_exact(command, work, invoking);
  if (
    dependencies.state.is_retiring(command.child.child_id) ||
    dependencies.state.is_retired(command.child.child_id)
  )
    throw new BackendSpawnFailed('source child identity was retired');
  let result: JsonObject;
  if (command.arguments.kind === 'start') {
    if (dependencies.state.admission_stopped)
      throw new MachineChildAdmissionRefused('executor is quiescing');
    const child = await dependencies.native_children.start(
      command.child,
      command.arguments,
      invoking,
    );
    const identity = child.native.process_session_identity;
    result = identity ? { process_session_identity: identity } : {};
  } else {
    const child = dependencies.native_children.get(command.child.child_id);
    if (child === null) {
      const failed = start_failed.get(command.child.child_id);
      return outcome(command, 'refused', {
        reason: CHILD_START_FAILED,
        error_message:
          failed && same_reference(failed.child, command.child)
            ? outcome_detail(failed, 'unknown')
            : 'this machine has no agent for this conversation',
      });
    }
    if (!same_reference(child.reference, command.child))
      return outcome(command, 'uncertain', { reason: 'child_gone' });
    // A stale steer must reach the driver and refuse, so the prior turn's ending can settle.
    const waits_for_activation = command.arguments.kind !== 'steer';
    for (;;) {
      if (waits_for_activation && child.pending_agent_turn != null)
        await child.pending_agent_turn.promise;
      const release = await child.lock.acquire();
      if (waits_for_activation && child.pending_agent_turn != null) {
        release();
        continue;
      }
      try {
        if (
          dependencies.state.is_retiring(command.child.child_id) ||
          dependencies.native_children.is_retiring(command.child.child_id)
        )
          throw new MachineChildAdmissionRefused('source child identity is retiring');
        // A refused activation can leave native work without a registered turn.
        // Allow cleanup of that work. Fence a newer turn with a known identity.
        if (
          command.operation === 'cancel_running_turn' &&
          command.turn !== null &&
          child.active_turn !== null &&
          !same_wire(child.active_turn, command.turn, 'TurnToken')
        )
          return outcome(command, 'refused', {
            reason: CommandSettlementReason.cancel_turn_no_longer_active,
          });
        result = await invoke(dependencies, child, command, invoking);
        break;
      } finally {
        release();
      }
    }
  }
  if (result.cancellation === 'unconfirmed') return outcome(command, 'uncertain', result);
  return outcome(command, result.kind === 'steer_uncertain' ? 'uncertain' : 'succeeded', result);
}
