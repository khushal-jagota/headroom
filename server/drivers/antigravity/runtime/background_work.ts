/** agy tool calls that keep work alive after their prompt: async commands and schedules. */
import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';

export function antigravity_background_task_description(
  update: SessionNotification['update'],
): string | null {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
    return null;
  const input = update.rawInput;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const values = input as Record<string, unknown>;
  if (
    typeof values.WaitMsBeforeAsync !== 'number' ||
    !Number.isFinite(values.WaitMsBeforeAsync) ||
    values.WaitMsBeforeAsync < 0 ||
    typeof values.CommandLine !== 'string' ||
    !values.CommandLine.trim()
  )
    return null;
  return values.CommandLine;
}

/** agy's `schedule` tool: a one-shot timer (DurationSeconds) or a cron job (CronExpression). */
export function antigravity_schedules_native_timer(update: SessionNotification['update']): boolean {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
    return false;
  const input = update.rawInput;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const values = input as Record<string, unknown>;
  return (
    typeof values.Prompt === 'string' &&
    (typeof values.DurationSeconds === 'number' || typeof values.CronExpression === 'string')
  );
}
