import { UPDATE_CONFIRMATION_MS } from "../config";
import type { ConnectionStatus } from "../../liveSocket";
import type { UpdateStatus } from "../contracts";
import { update_copy } from "../../../../../server/environments/updates/logic/card";

/** What the one update card shows. `null` is no card. */
export type UpdateCardState =
  | "check_unavailable" | "mac_available" | "available" | "refresh_needed"
  | "failed" | "unreachable" | "offline" | "machine_failed" | "done";
export type UpdatePresentation = { state: UpdateCardState | null; dimmed: boolean };

/** What the card's action button does. */
export type UpdateCardAction = "install" | "refresh" | "retry" | "reconnect" | "retry_machines";
export type UpdateCard = {
  word: string;
  tone: "changing" | "settled" | "wrong" | "done";
  action?: { label: string; does: UpdateCardAction };
  detail?: string;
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

/** An observed machine transition starts the clock. A later visit uses the original receipt. */
export function updateSuccess(
  status: UpdateStatus | undefined, previous: UpdateSuccess, observedAttempt: string | null, now: number, covered = false,
): UpdateSuccess {
  const attempt = status?.attempt;
  if (!status) return previous;
  if (!status.app_sha || attempt?.state !== "done" || attempt.to_sha !== status.app_sha) return null;
  const attemptId = attempt.attempt_id;
  if ((covered && observedAttempt === attemptId) || status.machines.some(machine => machine.state !== "current"))
    return { attemptId, currentAt: null };
  if (previous?.attemptId === attemptId) return { attemptId, currentAt: previous.currentAt ?? now };
  const completed = Date.parse(attempt.completed_at ?? "");
  if (observedAttempt === attemptId) return { attemptId, currentAt: now };
  return Number.isFinite(completed) ? { attemptId, currentAt: completed } : null;
}

export function updateConfirmationUntil(success: UpdateSuccess): number | null {
  return success?.currentAt != null ? success.currentAt + UPDATE_CONFIRMATION_MS : null;
}

/** The server owns update facts. Only the connection and this page's version overlay them. */
export function updatePresentation({ status, connection, pageIsBehind, covered, macAvailable, success, now }: UpdatePresentationInput): UpdatePresentation {
  if (covered) return { state: null, dimmed: false };
  if (connection === "offline") return { state: "offline", dimmed: true };
  if (connection === "unreachable") return { state: "unreachable", dimmed: true };
  if (pageIsBehind) return { state: "refresh_needed", dimmed: false };
  if (status?.state === "available" || status?.state === "failed") return { state: status.state, dimmed: false };
  if (macAvailable) return { state: "mac_available", dimmed: false };
  if (machineFailureCard(status)) return { state: "machine_failed", dimmed: false };
  const until = updateConfirmationUntil(success);
  if (success && (until === null || now < until)) return { state: "done", dimmed: false };
  return { state: status?.state === "check_unavailable" ? status.state : null, dimmed: false };
}

export function machineFailureCard(status: UpdateStatus | undefined): UpdateCard | null {
  const experience = status?.card?.experience;
  const failed = status?.card?.experience?.machine_failure;
  if (failed) return {
    word: failed.title, tone: "wrong",
    action: failed.can_retry ? { label: updateWords(status).failed.retry, does: "retry_machines" } : undefined,
  };
  if (experience) return null;
  // Older cards have machine rows with their own retry permission.
  const rows = status?.card?.machines.filter(machine => machine.state === "failed" || machine.state === "unavailable") ?? [];
  if (!rows.length) return null;
  return {
    word: `${rows.length === 1 ? rows[0].name : `${rows.length} machines`} didn't update`, tone: "wrong",
    action: rows.some(machine => machine.can_retry) ? { label: updateWords(status).failed.retry, does: "retry_machines" } : undefined,
  };
}

export function updateCard(state: UpdateCardState, status: UpdateStatus | undefined): UpdateCard {
  switch (state) {
    case "mac_available":
      return { word: "Update available", tone: "settled", action: { label: "Update", does: "install" } };
    case "refresh_needed":
      return { word: "Refresh to load this version", tone: "settled", action: { label: "Refresh", does: "refresh" } };
    case "unreachable":
      return { word: "Can't reach Panels", tone: "wrong", detail: "Trying again every few seconds", action: { label: "Try now", does: "reconnect" } };
    case "offline":
      return { word: "This device is offline", tone: "wrong", detail: "Panels reconnects when the network is back", action: { label: "Try now", does: "reconnect" } };
    case "done":
      return { word: updateWords(status).current, tone: "done" };
    case "machine_failed":
      return machineFailureCard(status) ?? { word: "", tone: "wrong" };
  }
  const card = status?.card;
  if (!card) return updateCard("refresh_needed", status);
  return {
    word: card.title, tone: card.tone,
    detail: state === "check_unavailable" ? card.detail ?? undefined : undefined,
    action: card.action ?? undefined,
  };
}

/**
 * Whether the update status must poll. Its revision carries every move the server announces.
 * An update in progress can pause the change signal with the server, and an unread status or a
 * paused page has nothing else to bring it back, so those poll.
 */
export function updateNeedsPolling(status: UpdateStatus | undefined, pressed: boolean, paused: boolean): boolean {
  if (!status || pressed || paused || status.state === "updating") return true;
  if (status.attempt && ["preparing", "installing"].includes(status.attempt.state)) return true;
  return status.machines.some(machine => machine.state === "waiting" || machine.state === "updating");
}
