import type { TrackedWaitKind } from './contracts.ts';
export const STALL_CHECK_INTERVAL_SECONDS = 15;
export const MACHINE_ITEM_NO_PROGRESS_LIMIT_SECONDS = 180;
export const COMMAND_UNFETCHED_LIMIT_SECONDS = 120;
export const VPS_SAVE_RETRY_LIMIT_SECONDS = 120;
// A save that gave up does not recover by waiting, so it alarms at the next check.
export const VPS_SAVE_FAILED_LIMIT_SECONDS = 0;
export const MACHINE_STOP_PROOF_LIMIT_SECONDS = 180;
export const MACHINE_ITEM_SETTLING_LIMIT_SECONDS = 120;
export const MACHINE_REPLACEMENT_PENDING_LIMIT_SECONDS = 180;
export const MACHINE_TURN_SILENT_LIMIT_SECONDS = 180;
export const MACHINE_LEASE_FAILING_LIMIT_SECONDS = 180;
export const MACHINE_LEASE_FAILING_RECENT_CONTACT_SECONDS = 60;
export const MACHINE_LEASE_FAILING_UNANSWERED_CONTACT_SECONDS = 20;
export const MACHINE_CANCEL_RETIREMENT_LIMIT_SECONDS = 180;
export const VPS_REPLACEMENT_RETIRING_LIMIT_SECONDS = 180;
export const MACHINE_PRESENT_GAP_SECONDS = 60;
export const MACHINE_PRESENT_STRETCH_MIN_SECONDS = 60;
export const WATCHDOG_INTERVAL_SECONDS = 30;
export const CHECKER_HEARTBEAT_STALE_SECONDS = 90;
export function stall_limit_seconds(kind: TrackedWaitKind): number {
  return {
    machine_items_not_moving: MACHINE_ITEM_NO_PROGRESS_LIMIT_SECONDS,
    machine_command_unfetched: COMMAND_UNFETCHED_LIMIT_SECONDS,
    machine_stop_unproven: MACHINE_STOP_PROOF_LIMIT_SECONDS,
    machine_replacement_pending: MACHINE_REPLACEMENT_PENDING_LIMIT_SECONDS,
    machine_turn_silent: MACHINE_TURN_SILENT_LIMIT_SECONDS,
    machine_lease_failing: MACHINE_LEASE_FAILING_LIMIT_SECONDS,
    machine_item_still_saving: MACHINE_ITEM_SETTLING_LIMIT_SECONDS,
    vps_save_retrying: VPS_SAVE_RETRY_LIMIT_SECONDS,
    vps_save_failed: VPS_SAVE_FAILED_LIMIT_SECONDS,
    machine_cancel_retirement: MACHINE_CANCEL_RETIREMENT_LIMIT_SECONDS,
    vps_replacement_retiring: VPS_REPLACEMENT_RETIRING_LIMIT_SECONDS,
  }[kind];
}
