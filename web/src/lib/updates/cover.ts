import { onDeviceClock } from "../serverClock";
import type { ConnectionStatus } from "../../lib/liveSocket";
import type { ServerUpdateStep } from "../../../../server/environments/updates/view_contracts";
import { UPDATE_DONE_HOLD_MS } from "./config";
import type { UpdateAttemptView, UpdateStatus } from "./contracts";
import { updateReady, updateWords, type UpdateSuccess } from "./logic/presentation";
import type { UpdatePauseReason } from "./writePause";

/** What an update is doing now. The server names its own steps, the Mac app adds its two, and
 * `waiting` covers a reopen or a lost connection before the server answers. */
export type UpdateStep = ServerUpdateStep | "machines" | "mac" | "waiting";

/** The words under the headline while an update runs. */
export const UPDATE_STEP_WORDS: Record<UpdateStep, string> = {
  backup: "Saving a backup",
  pausing: "Pausing agents",
  restarting: "Restarting the server",
  machines: "Updating machines",
  mac: "Restarting the Mac app",
  waiting: "Waiting for the server",
};

/** The take-over. `step` and `startedAt` draw the running line. Without a step, `detail` is the
 * line: the version when done, the reason when it failed. */
export type UpdateCoverView = {
  /** Only the Mac app can confirm completion before this page reads status. */
  desktopDone?: boolean;
  phase: "updating" | "late" | "done" | "failed" | "settled";
  title: string;
  lead: string;
  detail?: string | null;
  step?: UpdateStep | null;
  startedAt?: number | null;
  retry?: string;
  continue?: string;
};

type Progress = {
  deadlineAt: string | null;
  view: UpdateCoverView;
  /** When the owner pressed Update, so a reload keeps counting from the press. */
  startedAt?: number | null;
  /** The last step the server named, so a lost connection can say what it is waiting for. */
  step?: UpdateStep | null;
  /** When the take-over first said Updated. It holds that for `UPDATE_DONE_HOLD_MS`. */
  doneAt?: number | null;
};
export type UpdateSession = {
  progress: Progress | null;
  observedAttempt: string | null;
  success: UpdateSuccess;
  continued: string | null;
};
const empty: UpdateSession = { progress: null, observedAttempt: null, success: null, continued: null };

function sessionKey(): string {
  const server = document.querySelector<HTMLMetaElement>('meta[name="panels-server-address"]')?.content || location.origin;
  return "panels.update-experience:" + server;
}

export function readUpdateSession(): UpdateSession {
  try { return JSON.parse(sessionStorage.getItem(sessionKey()) ?? "null") ?? empty; }
  catch { return empty; }
}

export function saveUpdateSession(value: UpdateSession): void {
  try { sessionStorage.setItem(sessionKey(), JSON.stringify(value)); }
  catch { /* The mounted app can still follow the update. */ }
}

/** The Mac app reopens a finished update on its screens with `?updated=<Mac app version>`. The
 * page starts on the done take-over, and the address loses the mark so a reload does not repeat it. */
export function takeDesktopUpdateDone(now: number): void {
  const url = new URL(location.href);
  const version = url.searchParams.get("updated");
  if (version === null) return;
  url.searchParams.delete("updated");
  history.replaceState(history.state, "", url);
  const words = updateWords(undefined);
  const view: UpdateCoverView = { phase: "done", desktopDone: true, ...words.done!, detail: version ? `Version ${version}` : null };
  saveUpdateSession({ ...readUpdateSession(), progress: { deadlineAt: null, view, doneAt: now } });
}

/** The progress a page starts covered by. A done hold that has ended covers nothing. */
export function startingUpdateProgress(session: UpdateSession, now: number): Progress | null {
  const progress = session.progress;
  if (progress?.doneAt == null) return progress;
  if (now >= progress.doneAt + UPDATE_DONE_HOLD_MS) return null;
  if (progress.view.desktopDone) return progress;
  // A reload can restore a success from an earlier page before the latest status arrives.
  return { ...progress, view: { phase: "updating", ...updateWords(undefined).updating, step: "waiting" } };
}

/** While the server is down, a step it named before the restart says what is happening. */
export function stepWhileAway(last: UpdateStep | null | undefined): UpdateStep {
  return last === "pausing" || last === "restarting" ? "restarting" : "waiting";
}

export function updateCoverView({
  status, connection, starting, accepted, pause, behind, session, now, pressedAt = null,
}: {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  starting: boolean;
  accepted: UpdateAttemptView | null;
  pause: UpdatePauseReason | null;
  behind: boolean;
  session: UpdateSession;
  now: number;
  /** When this device pressed, on its own clock. */
  pressedAt?: number | null;
}): UpdateCoverView | null {
  if (pause === "move") return null;
  const words = updateWords(status);
  const attempt = status?.attempt;
  const knownFailure = attempt?.state === "failed" &&
    (status?.state === "failed" || session.observedAttempt === attempt.attempt_id);
  if (status && !starting && knownFailure && session.continued !== attempt.attempt_id) {
    const failure = status.card?.experience?.failure;
    const canContinue = status.writes_admitted !== false;
    return {
      phase: "failed", title: words.failed.title,
      lead: failure?.previous_version_available ? words.failed.restored : words.failed.not_restored ?? "",
      detail: failure?.detail ?? attempt.detail,
      retry: canContinue && status.allowed_actions.includes("retry") ? words.failed.retry : undefined,
      continue: canContinue ? words.failed.continue : undefined,
    };
  }
  const progress = session.progress;
  if (progress?.doneAt != null) {
    const held = startingUpdateProgress(session, now);
    if (!held || !status || held.view.desktopDone) return held?.view ?? null;
  }
  const reconnecting = connection === "offline" || connection === "unreachable";
  // Once the page is usable, a late or failed machine belongs in the sidebar. A cover
  // would hide its retry button and could wait forever for an absent machine.
  if (progress && status && !starting && !behind && connection === "connected" && !pause &&
    updateReady(status, accepted?.attempt_id ?? session.observedAttempt) && words.done)
    return { phase: "done", ...words.done };
  const replacing = progress && (!status || pause === "screens" || behind ||
    (connection !== "connected" && attempt?.state === "done"));
  if (!starting && status?.state !== "updating" && (pause !== "update" || knownFailure) && !replacing)
    return null;
  const deadline = Date.parse(status?.deadline_at ?? accepted?.deadline_at ?? progress?.deadlineAt ?? "");
  const phase = reconnecting && Number.isFinite(deadline) && now >= deadline ? "late" : "updating";
  const running = attempt?.state === "preparing" || attempt?.state === "installing";
  const named = running && !reconnecting ? attempt.step ?? null : null;
  const step = named ?? (reconnecting || !status || progress?.step === "pausing" || progress?.step === "restarting"
    ? stepWhileAway(progress?.step) : progress?.step ?? null);
  // The time counts on this device's clock: from the press here, or from the server's start,
  // corrected by how far the server's clock is from this one.
  const serverStart = Date.parse((running ? attempt.started_at : null) ?? accepted?.started_at ?? "");
  const startedAt = progress?.startedAt ?? pressedAt ??
    (Number.isFinite(serverStart) ? onDeviceClock(serverStart) : now);
  if (!status && progress?.view.phase === phase) return { ...progress.view, step, startedAt };
  return { phase, ...words[phase], step, startedAt };
}
