/**
 * Claude's own timers: CronCreate jobs and ScheduleWakeup wakeups. They live in the CLI process
 * and fire there as commands that no host sent.
 */
import type { HookCallbackMatcher, HookEvent } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeSdkMessage } from './query_contracts.ts';

/** The tools whose success arms a timer in this process. */
const TIMER_SCHEDULING_TOOLS = ['CronCreate', 'ScheduleWakeup'];

/**
 * A timer fire starts a command, and its `started` lifecycle frame names the scheduler in
 * `wakeup_source` (capability `lifecycle_wakeup_source_v1`). The frame comes before every other
 * frame of that command. Prompt text, tool names and timing are never the signal.
 */
export function timer_turn_reason(message: ClaudeSdkMessage): string | null {
  if (
    message.type !== 'command_lifecycle' ||
    message.state !== 'started' ||
    typeof message.command_uuid !== 'string' ||
    typeof message.wakeup_source !== 'string'
  )
    return null;
  return message.wakeup_source === 'loop_wakeup'
    ? 'A wakeup that the agent scheduled fired'
    : 'A timer that the agent scheduled fired';
}

/**
 * A successful scheduling call says that a timer can fire. Each turn's Stop hook lists the
 * session's timers that can still fire, so it confirms cancellation, expiry and a rearm. A Stop
 * input without that list says nothing, and the last report stands.
 */
export function native_timer_hooks(
  report: (timers_can_fire: boolean) => void,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  return {
    PostToolUse: [
      {
        matcher: TIMER_SCHEDULING_TOOLS.join('|'),
        hooks: [
          async (input) => {
            if ('tool_name' in input && TIMER_SCHEDULING_TOOLS.includes(input.tool_name))
              report(true);
            return {};
          },
        ],
      },
    ],
    Stop: [
      {
        hooks: [
          async (input) => {
            const timers = (input as { session_crons?: unknown }).session_crons;
            if (Array.isArray(timers)) report(timers.length > 0);
            return {};
          },
        ],
      },
    ],
  };
}
