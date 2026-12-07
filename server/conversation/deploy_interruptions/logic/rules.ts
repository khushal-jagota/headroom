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
