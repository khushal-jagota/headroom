import type { CaptureState } from '../contracts.ts';
export function combine_capture_states(first: CaptureState, second: CaptureState): CaptureState {
  return first === 'unavailable' || second === 'unavailable' ? 'unavailable' : 'captured';
}
export function matches_occurrence(
  captured_occurrence: string | null,
  current_occurrence: string | null,
  captured_epoch: string | null,
  current_epoch: string | null,
  current_status: string | null,
): boolean {
  const exact =
    captured_occurrence !== null
      ? captured_occurrence === current_occurrence
      : captured_epoch !== null && captured_epoch === current_epoch;
  return exact && ['intent', 'running', 'unavailable'].includes(current_status ?? '');
}
/** The interrupted turn belongs to the Ticket's step that is still active. */
export function attempt_matches(values: {
  readonly exact: boolean;
  readonly captured_conversation: string;
  readonly current_conversation: string | null;
  readonly captured_attempt_id: number | null;
  readonly current_attempt_id: number | null;
  readonly captured_state: string | null;
  readonly current_state: string | null;
  readonly stage: string;
}): boolean {
  return (
    values.exact &&
    values.stage !== 'done' &&
    values.current_conversation === values.captured_conversation &&
    values.captured_state === 'active' &&
    values.current_state === 'active' &&
    values.captured_attempt_id !== null &&
    values.captured_attempt_id === values.current_attempt_id
  );
}
