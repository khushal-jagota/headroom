import { parse_safety_refusal } from '../safety_refusal.ts';
import { dangerous_mode_option_id } from './dangerous_mode.ts';
/** Translate backend facts without provider execution or database access. */
import {
  AgentMessageCompleted,
  CommandReplyReported,
  SystemNoticeReported,
  ContextCompacted,
  PermissionAskRaised,
  PlanUpdated,
  TokenUsageReported,
  ToolCallFinished,
  ToolCallStarted,
  TurnEnded,
  UserInputFailed,
  UserInputRequested,
} from '../backends/contracts.ts';
import type { BackendEventValue, TurnToken } from '../backends/contracts.ts';
import {
  AgentMessageEventPayload,
  AutomaticCompactionResult,
  CommandReplyEventPayload,
  SafetyCheckRefusedEventPayload,
  SystemNoticeEventPayload,
  ContextCompactedEventPayload,
  PermissionAskedEventPayload,
  PlanUpdatedEventPayload,
  TokenUsageEventPayload,
  ToolCallFinishedEventPayload,
  ToolCallStartedEventPayload,
  TurnEndedEventPayload,
  UserInputFailedEventPayload,
  UserInputRequestedEventPayload,
} from '../events.ts';
import type { ConversationEventPayload } from '../events.ts';
import type { RunningTurn } from '../record/contracts.ts';
import {
  LifecycleKind as K,
  LifecycleOperation as O,
  LifecycleStatus as S,
} from '../record/lifecycle.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';

export interface InterpretedBackendEvent {
  readonly payloads: readonly ConversationEventPayload[];
  readonly lifecycle: readonly LifecycleFact[];
  readonly predicted: RunningTurn | null;
  readonly compacted: boolean;
  readonly compaction_result: AutomaticCompactionResult | null;
}
/** The longest failed-turn summary and recorded backend failure detail. */
const FAILURE_SUMMARY_MAXIMUM_CHARACTERS = 240;
// A credential in a URL query, such as `?key=` or `&access_token=`.
const SECRET_QUERY_VALUE =
  /([?&](?:[\p{L}\p{N}]+[_-])*(?:key|token|secret|password|signature|sig)=)[^&#\s]+/giu;
/** Failure text on one line with credentials redacted, before any length cap. */
export function redacted_failure_text(detail: string | null): string {
  let text = (detail ?? '').trim().replace(/\s+/gu, ' ');
  text = text.replace(SECRET_QUERY_VALUE, '$1[redacted]');
  // Credential recognition retains control separators even when native display whitespace keeps them.
  // Keep Unicode credential-name boundaries and redaction for dotted/dotless I.
  const assignment =
    /(["']?(?<![\p{L}\p{N}_])(?:author[iİı]zat[iİı]on|password|ap[iİı][ \u0085\u001c-\u001f-]key|(?:[a-z0-9İı]+[_-])*(?:ap[iİı][_-]?key|author[iİı]zat[iİı]on|password|secret|token)(?:[_-][a-z0-9İı]+)*)(?![\p{L}\p{N}_])["']?[ \u0085\u001c-\u001f]*[:=][ \u0085\u001c-\u001f]*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:bearer[ \u0085\u001c-\u001f]+)?[^,;}]+)/giu;
  text = text.replace(assignment, '$1[redacted]');
  text = text.replace(
    /(?<![\p{L}\p{N}_])bearer[ \u0085\u001c-\u001f]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^ \u0085\u001c-\u001f]+)/giu,
    'Bearer [redacted]',
  );
  return text;
}
/** Redacted failure text cut to at most `maximum` characters. */
export function capped_failure_text(text: string, maximum: number): string {
  const points = Array.from(text);
  return points.length > maximum
    ? points
        .slice(0, maximum - 1)
        .join('')
        .replace(/ +$/u, '') + '…'
    : text;
}
export function normalized_failure_summary(detail: string | null): string {
  const text = redacted_failure_text(detail);
  if (!text) return 'the turn failed for an unknown reason';
  return capped_failure_text(text, FAILURE_SUMMARY_MAXIMUM_CHARACTERS);
}
/** A CLI error often ends with its cause, so a cut keeps the start and the end. */
const RECORDED_FAILURE_DETAIL_CUT_MARKER = ' … ';
/** A backend's failure text as a refusal records it: redacted and capped like a failed turn. */
export function recorded_failure_detail(detail: string | null): string | null {
  const text = redacted_failure_text(detail);
  if (!text) return null;
  const points = Array.from(text);
  if (points.length <= FAILURE_SUMMARY_MAXIMUM_CHARACTERS) return text;
  const kept = FAILURE_SUMMARY_MAXIMUM_CHARACTERS - RECORDED_FAILURE_DETAIL_CUT_MARKER.length;
  const start = Math.floor(kept / 2);
  return (
    points.slice(0, start).join('').trimEnd() +
    RECORDED_FAILURE_DETAIL_CUT_MARKER +
    points
      .slice(points.length - (kept - start))
      .join('')
      .trimStart()
  );
}
function copy_turn(running: RunningTurn): RunningTurn {
  return {
    ...running,
    pending_permission_ask_ids: new Set(running.pending_permission_ask_ids),
    pending_user_input_questions: new Map(running.pending_user_input_questions),
    permission_provider_ids: new Map(running.permission_provider_ids),
    user_input_provider_ids: new Map(running.user_input_provider_ids),
  };
}
/** Events that report on a turn without changing its state, so they stay valid after the turn ended. */
export function is_late_turn_event(event: BackendEventValue): boolean {
  return (
    event instanceof AgentMessageCompleted ||
    event instanceof ToolCallStarted ||
    event instanceof ToolCallFinished ||
    event instanceof PlanUpdated ||
    event instanceof TokenUsageReported
  );
}
export function interpret_backend_event(
  token: TurnToken | null,
  event: BackendEventValue,
  running: RunningTurn | null,
  known_lifecycle: readonly LifecycleFact[],
  dangerous_mode = false,
): InterpretedBackendEvent {
  let payloads: readonly ConversationEventPayload[] = [];
  let lifecycle: readonly LifecycleFact[] = [];
  const compacted = event instanceof ContextCompacted;
  let compaction_result: AutomaticCompactionResult | null = null;
  const predicted =
    running !== null &&
    (compacted ||
      event instanceof PermissionAskRaised ||
      event instanceof UserInputRequested ||
      event instanceof TurnEnded)
      ? copy_turn(running)
      : null;
  if (event instanceof AgentMessageCompleted)
    payloads = [new AgentMessageEventPayload({ content: event.content })];
  else if (event instanceof ToolCallStarted) payloads = [new ToolCallStartedEventPayload(event)];
  else if (event instanceof ToolCallFinished) payloads = [new ToolCallFinishedEventPayload(event)];
  else if (event instanceof PlanUpdated) payloads = [new PlanUpdatedEventPayload(event)];
  else if (event instanceof TokenUsageReported) payloads = [new TokenUsageEventPayload(event)];
  else if (event instanceof SystemNoticeReported) payloads = [new SystemNoticeEventPayload(event)];
  else if (event instanceof CommandReplyReported) {
    const refusal = parse_safety_refusal(event.reply_text);
    payloads = refusal
      ? [new SafetyCheckRefusedEventPayload(refusal)]
      : [new CommandReplyEventPayload(event)];
  } else if (compacted) {
    payloads = [new ContextCompactedEventPayload()];
    if (predicted) predicted.compaction_confirmed = true;
  } else if (event instanceof PermissionAskRaised && token) {
    const identity = `${token.turn_number}:permission:${event.ask.ask_id}`;
    payloads = [
      new PermissionAskedEventPayload({
        ...event.ask,
        ask_id: identity,
        dangerous_mode_option_id: dangerous_mode ? dangerous_mode_option_id(event.ask) : null,
      }),
    ];
    lifecycle = [
      {
        kind: K.request,
        identity,
        turn_number: token.turn_number,
        operation: O.permission,
        status: S.pending,
        provider_identity: event.ask.ask_id,
      },
    ];
    predicted?.pending_permission_ask_ids.add(identity);
    predicted?.permission_provider_ids.set(identity, event.ask.ask_id);
  } else if (event instanceof UserInputRequested && token) {
    const identity = `${token.turn_number}:user_input:${event.request.request_id}`;
    payloads = [new UserInputRequestedEventPayload({ ...event.request, request_id: identity })];
    lifecycle = [
      {
        kind: K.request,
        identity,
        turn_number: token.turn_number,
        operation: O.user_input,
        status: S.pending,
        provider_identity: event.request.request_id,
      },
    ];
    predicted?.pending_user_input_questions.set(identity, event.request.questions);
    predicted?.user_input_provider_ids.set(identity, event.request.request_id);
  } else if (event instanceof UserInputFailed && token) {
    payloads = [
      new UserInputFailedEventPayload({
        ...event,
        request_id: `${token.turn_number}:user_input:${event.request_id}`,
      }),
    ];
  } else if (event instanceof TurnEnded && running) {
    compaction_result =
      running.automatic_compaction && event.ending === 'completed' && !running.compaction_confirmed
        ? AutomaticCompactionResult.not_compacted
        : null;
    payloads = [
      new TurnEndedEventPayload({
        ending: event.ending,
        error_summary:
          event.ending === 'failed' ? normalized_failure_summary(event.error_summary) : null,
        automatic_compaction_result: compaction_result,
      }),
    ];
    lifecycle = [
      {
        kind: K.turn,
        identity: String(running.token.turn_number),
        turn_number: running.token.turn_number,
        operation: O.turn,
        status: event.ending,
        provider_identity: null,
      },
      ...known_lifecycle
        .filter(
          (fact) =>
            fact.kind === K.request &&
            fact.turn_number === running.token.turn_number &&
            (fact.status === S.pending || fact.status === S.answering),
        )
        .map((fact) => ({ ...fact, status: S.unavailable })),
    ];
    if (predicted) {
      predicted.ended = true;
      predicted.pending_permission_ask_ids.clear();
      predicted.pending_user_input_questions.clear();
      predicted.permission_provider_ids.clear();
      predicted.user_input_provider_ids.clear();
    }
  }
  return { payloads, lifecycle, predicted, compacted, compaction_result };
}
