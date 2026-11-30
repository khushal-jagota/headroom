/** Words for messages the server holds for a busy agent. Which messages those are, and in
 *  what order, is the sent-message ledger's (sentMessages/). */
import { messageContentText, type MessagePiece, type SentMessagePiece } from "./wire";

/** Context: why this conversation's queued messages wait for its machine, such as
 *  "Waiting for Mac 1", or null while the machine is present. */
export const MACHINE_WAITING_REASON = Symbol("conversation-machine-waiting-reason");
export type MachineWaitingReason = () => string | null;

/** A queued message as one line: its words, or what it carries when it has none. */
export function queuedMessageLabel(content: readonly (MessagePiece | SentMessagePiece)[]): string {
  const words = messageContentText(content);
  if (words !== "") return words;
  const imageCount = content.filter((piece) => piece.piece === "image").length;
  const fileCount = content.filter((piece) => piece.piece === "file" || piece.piece === "video_upload" || piece.piece === "attachment_upload").length;
  if (imageCount > 0 && fileCount > 0) {
    return `${imageCount} image${imageCount === 1 ? "" : "s"} · ${fileCount} file${fileCount === 1 ? "" : "s"}`;
  }
  if (fileCount > 0) return fileCount === 1 ? "File message" : `${fileCount} files`;
  return imageCount === 1 ? "Image message" : `${imageCount} images`;
}
