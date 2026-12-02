/** Display upstream system notices without changing a turn's terminal result. */
import type { ClaudeSdkMessage } from './query_contracts.ts';

export function system_notice(message: ClaudeSdkMessage): string | null {
  if (message.type !== 'system') return null;
  if (message.subtype === 'informational' && typeof message.content === 'string')
    return `Claude: ${message.content}`;
  if (message.subtype === 'notification' && typeof message.text === 'string')
    return `Claude: ${message.text}`;
  if (message.subtype !== 'session_writes_lost') return null;
  const lost = Array.isArray(message.lost) ? message.lost : [];
  const details: string[] = [];
  if (lost.includes('transcript')) {
    const sessions = Array.isArray(message.transcript_session_ids)
      ? message.transcript_session_ids.filter((id): id is string => typeof id === 'string')
      : [];
    details.push(
      `Claude could not save conversation history${sessions.length ? ` for sessions ${sessions.join(', ')}` : ''}. Resume can miss part of the conversation.`,
    );
  }
  if (lost.includes('global_config'))
    details.push('Claude could not save its global configuration.');
  if (!details.length) details.push('Claude could not save session data.');
  const code = typeof message.error_code === 'string' ? ` (${message.error_code})` : '';
  return `${details.join(' ')}${code} Responses already received remain available in Panels.`;
}
