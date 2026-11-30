/** How the thread and the queue tray draw a sent message. They read the ledger and decide
 *  nothing about its fate. */
import type { SentMessage } from "./fate";

export const TRANSCRIPT_SEND_ACTIONS = Symbol("transcript-send-actions");
/** What the thread and the tray can do with a message the server holds, or one still in this tab. */
export type TranscriptSendActions = {
  running(): boolean;
  canSteer(): boolean;
  discard(heldPromptId: string): Promise<unknown> | void;
  promote(heldPromptId: string, mode: "send_now" | "steer"): Promise<unknown> | void;
  editHeld(heldPromptId: string, words: string): Promise<unknown> | void;
  canEditHeld(): boolean;
  editUpload?(id: string): Promise<unknown> | void;
  retryUpload?(id: string): Promise<unknown> | void;
};

export type UploadPresentation = {
  failed: boolean;
  note: string;
  files: readonly { name: string; progress: number | null; note: string; failed: boolean }[];
};

/** A message still in this tab, sent from a composer: each file's progress, and one line for
 *  the message. A paused or refused one offers Try again and Edit. */
export function uploadPresentation(message: SentMessage): UploadPresentation | null {
  const inTab = message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local === true);
  if (!inTab || (!message.uploads?.length && !message.composerAttempt)) return null;
  const files = (message.uploads ?? []).map(file => ({
    name: file.fileName,
    progress: file.phase === "uploading" && file.byteCount > 0 ? Math.min(100, Math.floor(file.receivedBytes * 100 / file.byteCount)) : null,
    note: file.phase === "ready" ? "Uploaded"
      : file.phase === "failed" || file.phase === "interrupted" ? file.error ?? "Attach again"
      : file.phase === "validating" ? "Checking file…" : "Uploading…",
    failed: file.phase === "failed" || file.phase === "interrupted"
  }));
  const failed = message.fate.kind === "refused" || files.some(file => file.failed);
  const note = message.fate.kind === "refused" ? message.fate.reason
    : message.fate.kind === "waiting" && message.fate.paused ? message.fate.paused
    : failed ? "An attachment could not be uploaded."
    : files.some(file => file.note !== "Uploaded") ? "Uploading…" : "Sending…";
  return { failed: failed || (message.fate.kind === "waiting" && !!message.fate.paused), note, files };
}
