import { UPDATE_CONFIRMATION_MS } from "../config";
import type { DesktopUpdateResult } from "../../../../../desktop/src/updates/contracts";
import type { ConnectionStatus } from "../../liveSocket";
import type { MachineUpdateState, UpdateStatus } from "../contracts";
import { update_copy } from "../../../../../server/environments/updates/logic/card";

/** What the one update card shows. `null` is no card. */
export type UpdateCardState =
  | "check_unavailable" | "mac_available" | "available" | "refresh_needed"
  | "failed" | "unreachable" | "offline" | "machine_failed" | "done";
export type UpdatePresentation = { state: UpdateCardState | null };

/** What the card's action button does. */
export type UpdateCardAction = "install" | "refresh" | "retry" | "reconnect" | "retry_machines";
/** One card row. `update` is the blue card for news about a version, `plain` the rail's grey,
 * `quiet` the grey line for the saved session. `mark` draws a check or a problem before the words. */
export type UpdateCard = {
  word: string;
  tone: "update" | "plain" | "quiet";
  mark?: "done" | "problem";
  /** A dimmer word after the main one, such as the version. */
  version?: string;
  action?: { label: string; does: UpdateCardAction };
};

export type UpdatePresentationInput = {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  /** The running SHA differs from the SHA this page booted with. */
  pageIsBehind: boolean;
  covered: boolean;
  macAvailable?: boolean;
  success: { attemptId: string; currentAt: number | null } | null;
  now: number;
};

export type UpdateSuccess = UpdatePresentationInput["success"];
export const updateWords = (status: UpdateStatus | undefined) => status?.card?.experience?.copy ?? update_copy;

function machineReady(machine: MachineUpdateState): boolean {
  // For older releases without a build ID, the server checks the reported revision.
  return machine.state === "current" && !machine.changed &&
    (machine.target_build_id === null || machine.build_id === machine.target_build_id);
}

/** Retained targets from other attempts have their own progress and retry. */
export function updateReady(status: UpdateStatus, attemptId: string | null): boolean {
  const attempt = status.attempt;
  return attempt?.state === "done" && attempt.attempt_id === attemptId &&
    !!status.app_sha && attempt.to_sha === status.app_sha &&
    status.state !== "updating" && status.writes_admitted &&
    status.machines.every(machine => machine.attempt_id !== attemptId || machineReady(machine));
}

/** A native run finishes after its server receipt. Other clients follow machine progress. */
export function updateSuccess(
  status: UpdateStatus | undefined, previous: UpdateSuccess, observedAttempt: string | null, now: number, covered = false,
  desktop: DesktopUpdateResult | null = null,
): UpdateSuccess {
  const attempt = status?.attempt;
  if (!status) return previous;
  if (!status.app_sha || attempt?.state !== "done" || attempt.to_sha !== status.app_sha) return null;
  const attemptId = attempt.attempt_id;
  const native = desktop?.attemptId === attemptId ? desktop : null;
  if (native?.completedAt === null) return null;
  if ((covered && (native || observedAttempt === attemptId)) || !updateReady(status, attemptId))
    return { attemptId, currentAt: null };
  // Once the cover clears, keep that later start across reads and reloads.
  if (previous?.attemptId === attemptId)
    return { attemptId, currentAt: Math.max(previous.currentAt ?? now, native?.completedAt ?? 0) };
  if (native) return { attemptId, currentAt: native.completedAt };
  const completed = Date.parse(attempt.completed_at ?? "");
  if (observedAttempt === attemptId) return { attemptId, currentAt: now };
  return Number.isFinite(completed) ? { attemptId, currentAt: completed } : null;
}

export function updateConfirmationUntil(success: UpdateSuccess): number | null {
  return success?.currentAt != null ? success.currentAt + UPDATE_CONFIRMATION_MS : null;
}

/** The server owns update facts. Only the connection and this page's version overlay them. */
export function updatePresentation({ status, connection, pageIsBehind, covered, macAvailable, success, now }: UpdatePresentationInput): UpdatePresentation {
  if (covered) return { state: null };
  if (connection === "offline") return { state: "offline" };
  if (connection === "unreachable") return { state: "unreachable" };
  if (pageIsBehind) return { state: "refresh_needed" };
  if (status?.state === "available" || status?.state === "failed") return { state: status.state };
  if (macAvailable) return { state: "mac_available" };
  if (machineFailureCard(status)) return { state: "machine_failed" };
  const until = updateConfirmationUntil(success);
  if (until !== null && now < until && status && success && updateReady(status, success.attemptId)) return { state: "done" };
  return { state: status?.state === "check_unavailable" ? status.state : null };
}

export function machineFailureCard(status: UpdateStatus | undefined): UpdateCard | null {
  const experience = status?.card?.experience;
  const failed = status?.card?.experience?.machine_failure;
  if (failed) return {
    word: failed.title, tone: "plain", mark: "problem",
    action: failed.can_retry ? { label: updateWords(status).failed.retry, does: "retry_machines" } : undefined,
  };
  if (experience) return null;
  // Older cards have machine rows with their own retry permission.
  const rows = status?.card?.machines.filter(machine => machine.state === "failed" || machine.state === "unavailable") ?? [];
  if (!rows.length) return null;
  return {
    word: `${rows.length === 1 ? rows[0].name : `${rows.length} machines`} didn't update`, tone: "plain", mark: "problem",
    action: rows.some(machine => machine.can_retry) ? { label: updateWords(status).failed.retry, does: "retry_machines" } : undefined,
  };
}

/** The card's words. A message with an action is one whole-card press. `version` is the Mac
 * app's own version, which only the Mac app has. */
export function updateCard(state: UpdateCardState, status: UpdateStatus | undefined, version?: string | null): UpdateCard {
  const install = { label: "Update Panels", does: "install" } as const;
  // A server older than this page sends no card, so the page asks for its own refresh.
  if ((state === "available" || state === "failed" || state === "check_unavailable") && !status?.card)
    return updateCard("refresh_needed", status);
  switch (state) {
    case "mac_available":
    case "available":
      return { word: "Update Panels", tone: "update", action: state === "mac_available" || status?.card?.action ? install : undefined };
    case "refresh_needed":
      return { word: "Refresh to the new version", tone: "update", action: { label: "Refresh", does: "refresh" } };
    case "unreachable":
      return { word: "Can't reach Panels", tone: "plain", mark: "problem", action: { label: "Try now", does: "reconnect" } };
    case "offline":
      return { word: "This device is offline", tone: "plain", mark: "problem", action: { label: "Try now", does: "reconnect" } };
    case "done":
      return { word: "Updated", tone: "update", mark: "done", version: version ?? undefined };
    case "machine_failed":
      return machineFailureCard(status) ?? { word: "", tone: "plain" };
    case "failed": {
      const retry = status?.card?.action?.does === "retry";
      return { word: updateWords(status).failed.card, tone: "plain", mark: "problem",
        action: retry ? { label: updateWords(status).failed.retry, does: "retry" } : undefined };
    }
    case "check_unavailable":
      return { word: "Couldn't check for updates", tone: "plain", mark: "problem" };
  }
}

/**
 * Whether the update status must poll. Its revision carries every move the server announces.
 * An update in progress can pause the change signal with the server, and an unread status or a
 * paused page has nothing else to bring it back, so those poll.
 */
export function updateNeedsPolling(status: UpdateStatus | undefined, pressed: boolean, paused: boolean): boolean {
  if (!status || pressed || paused || status.state === "updating") return true;
  if (status.attempt && ["preparing", "installing"].includes(status.attempt.state)) return true;
  return status.machines.some(machine => machine.state === "waiting" || machine.state === "updating" ||
    (machine.attempt_id === status.attempt?.attempt_id && machine.state === "current" && !machineReady(machine)));
}
