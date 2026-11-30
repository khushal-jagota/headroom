import type { ReadSql } from '../core/database/contracts.ts';

export const TRACKED_WAIT_KINDS = [
  'machine_items_not_moving',
  'machine_command_unfetched',
  'machine_stop_unproven',
  'machine_replacement_pending',
  'machine_turn_silent',
  'machine_lease_failing',
  'machine_item_still_saving',
  'vps_save_retrying',
  'vps_save_failed',
  'machine_cancel_retirement',
  'vps_replacement_retiring',
] as const;
export type TrackedWaitKind = (typeof TRACKED_WAIT_KINDS)[number];
export const PAUSED_WHILE_MACHINE_AWAY: ReadonlySet<TrackedWaitKind> = new Set([
  'machine_items_not_moving',
  'machine_command_unfetched',
  'machine_stop_unproven',
  'machine_replacement_pending',
  'machine_turn_silent',
  'machine_cancel_retirement',
]);
export interface TrackedWait {
  readonly machine_id?: string | null;
  readonly kind: TrackedWaitKind;
  readonly wait_key: string;
  readonly conversation_id: string | null;
  readonly detail: string;
  readonly started_at_ms: number;
}
export function finding_key(wait: TrackedWait): string {
  return `${wait.kind}:${wait.wait_key}`;
}
export interface StallFinding {
  finding_key: string;
  kind: TrackedWaitKind;
  conversation_id: string | null;
  ticket_id: string | null;
  ticket_title: string | null;
  detail: string;
  stalled_since_ms: number;
  last_seen_at_ms: number;
  cleared_at_ms: number | null;
}
export interface StallSource {
  tracked_waits(sql: ReadSql, now_ms: number): readonly TrackedWait[];
}
export interface TrackedWaitHandle {
  set_detail(detail: string): void;
  close(): void;
}
export interface WaitRegistry {
  track(
    kind: TrackedWaitKind,
    wait_key: string,
    options: { detail: string; conversation_id?: string | null },
  ): TrackedWaitHandle;
  snapshot(): readonly TrackedWait[];
}
