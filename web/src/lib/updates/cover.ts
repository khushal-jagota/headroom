import type { ConnectionStatus } from "../../lib/liveSocket";
import type { UpdateAttemptView, UpdateStatus } from "./contracts";
import { updateWords, type UpdateSuccess } from "./logic/presentation";
import type { UpdatePauseReason } from "./writePause";

export type UpdateCoverView = {
  phase: "updating" | "late" | "failed" | "settled";
  title: string;
  lead: string;
  detail?: string | null;
  retry?: string;
  continue?: string;
};

type Progress = { deadlineAt: string | null; view: UpdateCoverView };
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

export function updateCoverView({
  status, connection, starting, accepted, pause, behind, session, now,
}: {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  starting: boolean;
  accepted: UpdateAttemptView | null;
  pause: UpdatePauseReason | null;
  behind: boolean;
  session: UpdateSession;
  now: number;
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
      lead: failure?.previous_version_available ? words.failed.restored : "",
      detail: failure?.detail ?? attempt.detail,
      retry: canContinue && status.allowed_actions.includes("retry") ? words.failed.retry : undefined,
      continue: canContinue ? words.failed.continue : undefined,
    };
  }
  const reconnecting = connection === "offline" || connection === "unreachable";
  const replacing = session.progress && (!status || pause === "screens" || behind ||
    (connection !== "connected" && attempt?.state === "done"));
  if (!starting && status?.state !== "updating" && (pause !== "update" || knownFailure) && !replacing)
    return null;
  const deadline = Date.parse(status?.deadline_at ?? accepted?.deadline_at ?? session.progress?.deadlineAt ?? "");
  const phase = reconnecting && Number.isFinite(deadline) && now >= deadline ? "late" : "updating";
  if (!status && session.progress?.view.phase === phase) return session.progress.view;
  return { phase, ...words[phase] };
}
