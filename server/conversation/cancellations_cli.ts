import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { emit, send } from '../cli/http.ts';
import { numeric_value, type NumericJSON } from '../core/http/numeric_json.ts';
import type { read_cancellations } from './cancellations.ts';

export async function run_cancellations(inv: Invocation): Promise<CommandResult> {
  const { conversation_id, limit, offset, as_json } = inv.values;
  const result: NumericJSON<{ cancellations: ReturnType<typeof read_cancellations> }> = await send(
    inv,
    'GET',
    `/api/conversation/conversations/${encodeURIComponent(conversation_id)}/cancellations`,
    {
      params: { limit, offset },
    },
  );
  const lines = result.cancellations.map((attempt) => {
    const principal =
      attempt.principal_kind === null ? null : `${attempt.principal_kind}/${attempt.principal_id}`;
    const origin = [principal, attempt.subsystem].filter(Boolean).join(' via ') || 'unknown origin';
    const time = new Date(numeric_value(attempt.requested_at_ms)!).toISOString();
    return `${time}  turn ${numeric_value(attempt.turn_number) ?? '?'}  ${attempt.operation}  ${attempt.outcome}  ${attempt.reason ?? 'unknown reason'}  ${origin}  child ${attempt.child_id ?? '?'}  command ${attempt.command_id ?? '—'}`;
  });
  return emit(result, as_json, lines.join('\n') || 'No cancellation records.');
}
