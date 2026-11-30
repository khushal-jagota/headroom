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
  removeUpload?(id: string): Promise<unknown> | void;
};

export type UploadPresentation = {
  failed: boolean;
  note: string;
  files: readonly { name: string; progress: number | null; note: string; failed: boolean }[];
};

/** A message still in this tab: each file's progress, and one line for the message. While it
 *  waits in the line its files are still on their way, tried again by the ledger when one drops.
 *  One that stepped out of the line, or waits for the person, offers Try Again, Edit and Remove. */
export function uploadPresentation(message: SentMessage): UploadPresentation | null {
  const waiting = message.fate.kind === "waiting";
  const inTab = waiting || (message.fate.kind === "refused" && message.fate.local === true);
  if (!inTab || (!message.uploads?.length && !message.composerAttempt && !message.sentFrom)) return null;
  const failed = !waiting || (message.fate.kind === "waiting" && !!message.fate.paused);
  const files = (message.uploads ?? []).map(file => {
    const dropped = file.phase === "failed" || file.phase === "interrupted";
    return {
      name: file.fileName,
      progress: file.phase === "uploading" && file.byteCount > 0 ? Math.min(100, Math.floor(file.receivedBytes * 100 / file.byteCount)) : null,
      note: file.phase === "ready" ? "Uploaded"
        : dropped ? (failed ? file.error ?? "Attach again" : "Trying again…")
        : file.phase === "validating" ? "Checking file…" : "Uploading…",
      failed: failed && dropped
    };
  });
  const note = message.fate.kind === "refused" ? message.fate.reason
    : message.fate.kind === "waiting" && message.fate.paused ? message.fate.paused
    : files.some(file => file.note !== "Uploaded") ? "Uploading…" : "Waiting…";
  return { failed, note, files };
}
