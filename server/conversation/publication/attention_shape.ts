/** The one check that a published attention value is complete. Writers and readers share it. */
import { CONVERSATION_ACTIVITIES } from '../activity.ts';

export function is_complete_attention(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const current = value as Record<string, unknown>;
  const signal = current.signal as Record<string, unknown> | undefined;
  return (
    Object.keys(current).sort().join(',') === 'activity,awaiting_answer,last_turn_failed,signal' &&
    (CONVERSATION_ACTIVITIES as readonly unknown[]).includes(current.activity) &&
    !!signal &&
    typeof signal === 'object' &&
    Object.keys(signal).sort().join(',') === 'message_for_owner,working' &&
    [
      signal.working,
      signal.message_for_owner,
      current.awaiting_answer,
      current.last_turn_failed,
    ].every((item) => typeof item === 'boolean')
  );
}
