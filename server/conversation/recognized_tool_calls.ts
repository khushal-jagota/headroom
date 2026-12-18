/** Tool calls the conversation names for what they are, from the record alone. */
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { BackgroundTaskStartedEventPayload, ToolCallStartedEventPayload } from './events.ts';

/**
 * Whether this call or background task starts a subagent, by the backend's own rule
 * (`recorded_subagent_launches`): Claude and Antigravity name a tool, Codex prefixes the
 * background task's id. A backend without a rule launches none that Panels can see.
 */
export function launches_subagent(
  payload: ToolCallStartedEventPayload | BackgroundTaskStartedEventPayload,
  backend_key: BackendInstanceId | null,
): boolean {
  if (payload.kind === 'background_task_started' && payload.tool_call_id) return true;
  const rule =
    backend_key === null ? undefined : built_in_driver_of(backend_key)?.recorded_subagent_launches;
  if (rule === undefined) return false;
  if (payload.kind === 'tool_call_started')
    return rule.kind === 'completed_tool' && rule.titles.includes(payload.title);
  return (
    rule.kind === 'background_start' &&
    payload.task_id.startsWith(rule.id_prefix) &&
    payload.task_id.length > rule.id_prefix.length
  );
}

/** A shell wrapper some backends put around the command: `bash -lc '…'`. */
const SHELL_WRAPPER = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/;
/** Where one shell command ends and the next begins. */
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/;

/**
 * Whether this call runs `panels send-message`. The conversation shows the message it sent
 * as its own row, so the command is not shown again beside it. Only the command itself
 * counts: a search for the words, such as `grep "panels send-message"`, does not.
 */
export function sends_panels_message(payload: ToolCallStartedEventPayload): boolean {
  if (payload.tool_kind !== 'execute') return false;
  const command = shell_command(payload).trim();
  const unwrapped = SHELL_WRAPPER.exec(command)?.[2] ?? command;
  return unwrapped
    .split(COMMAND_SEPARATOR)
    .some((part) => /^panels\s+send-message(?:\s|$)/.test(part.trim()));
}

/** The command line: Claude keeps it in the call's JSON input, other backends in its title. */
function shell_command(payload: ToolCallStartedEventPayload): string {
  if (payload.detail !== null && payload.detail.startsWith('{')) {
    try {
      const input: unknown = JSON.parse(payload.detail);
      const command = (input as { command?: unknown } | null)?.command;
      if (typeof command === 'string') return command;
    } catch {
      // Not JSON input: the title holds the command.
    }
  }
  return payload.title.replace(/^Run\s+/, '');
}
