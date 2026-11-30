import { UPDATE_CONFIRMATION_MS } from "../config";
import type { ConnectionStatus } from "../../liveSocket";
import type { UpdateStatus } from "../contracts";

/** What the one update card shows. `null` is no card. */
export type UpdateCardState =
  | "check_unavailable" | "available" | "updating" | "refresh_needed"
  | "failed" | "unreachable" | "offline" | "machines";
export type UpdatePresentation = { state: UpdateCardState | null; dimmed: boolean };

/** What the card's action button does. */
export type UpdateCardAction = "install" | "refresh" | "retry" | "reconnect";
export type UpdateCard = {
  word: string;
  tone: "changing" | "settled" | "wrong" | "done";
  action?: { label: string; does: UpdateCardAction };
  detail?: string;
  track?: boolean;
};

export type UpdatePresentationInput = {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  /** The running SHA differs from the SHA this page booted with. */
  pageIsBehind: boolean;
  /** The owner pressed an action that starts an update and the server has not answered yet. */
  starting: boolean;
  now: number;
};

/** The same receipt expires at the same time across reloads. */
export function updateConfirmationUntil(status: UpdateStatus | undefined): number | null {
  const attempt = status?.attempt;
  if (!status?.app_sha || attempt?.state !== "done" || attempt.to_sha !== status.app_sha) return null;
  const completed = Date.parse(attempt.completed_at ?? "");
  return Number.isFinite(completed) ? completed + UPDATE_CONFIRMATION_MS : null;
}

/** The server owns update facts. Only the connection and this page's version overlay them. */
export function updatePresentation({ status, connection, pageIsBehind, starting, now }: UpdatePresentationInput): UpdatePresentation {
  // The operating system has no network. The server is not at fault, and the words say so.
  if (connection === "offline") return { state: "offline", dimmed: true };
  // A lost stream shows the card at once.
  if (connection === "unreachable") {
    // A restart drops the connection. Until the server's deadline that is still the update.
    const deadline = Date.parse(status?.deadline_at ?? "");
    const updating = (starting || status?.state === "updating") && Number.isFinite(deadline) && now < deadline;
    return { state: updating ? "updating" : "unreachable", dimmed: true };
  }
  if (starting) return { state: "updating", dimmed: false };
  if (!status) return { state: null, dimmed: false };
  if (status.state === "up_to_date" || status.state === "not_checked" || status.state === "check_unavailable") {
    const until = updateConfirmationUntil(status);
    const recent = until !== null && now >= until - UPDATE_CONFIRMATION_MS && now < until;
    if (recent || status.machines.some(machine => machine.state !== "current"))
      return { state: "machines", dimmed: false };
    if (status.state !== "check_unavailable")
      return { state: pageIsBehind ? "refresh_needed" : null, dimmed: false };
  }
  return { state: status.state, dimmed: false };
}

/**
 * The card for a state. The server builds the card's words. This page adds only what the
 * browser alone knows: no network, a lost connection, an old page, and the moment after a press.
 */
export function updateCard(state: UpdateCardState, status: UpdateStatus | undefined): UpdateCard {
  switch (state) {
    case "refresh_needed":
      return { word: "Refresh to load this version", tone: "settled", action: { label: "Refresh", does: "refresh" } };
    case "unreachable":
      return { word: "Can't reach Panels", tone: "wrong", detail: "Trying again every few seconds", action: { label: "Try now", does: "reconnect" } };
    case "offline":
      return { word: "This device is offline", tone: "wrong", detail: "Panels reconnects when the network is back", action: { label: "Try now", does: "reconnect" } };
  }
  // A press, or a restart inside its deadline, is updating before the server can say so.
  if (!status || (state === "updating" && status.state !== "updating"))
    return { word: "Updating…", tone: "changing", track: true };
  // A server older than this page has no card. A reload loads its own words.
  const card = status.card;
  if (!card) return updateCard("refresh_needed", status);
  return { word: card.title, tone: card.tone, track: card.track || undefined,
    detail: card.detail ?? undefined, action: card.action ?? undefined };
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
