/** The composer's draft files for the tab. A file still in a draft is not a sent message:
 *  sent messages and their files belong to the sent-message ledger (../sentMessages/). */
import { hydrateAttachmentFile } from "./updateHandoff";
import { readConversationSessionValue } from "../managerPersistence";
const PREFIX = "panels:composer-local-sends:";

export function rememberDraftVideo(key: string, videos: readonly import("./contracts").PendingVideo[]): void {
  try {
    const value = videos.map(({file: _file, previewUrl: _previewUrl, localVideoUrl: _localVideoUrl, ...video}) => video);
    if (!value.length) window.sessionStorage.removeItem(PREFIX + "video:" + key);
    else window.sessionStorage.setItem(PREFIX + "video:" + key, JSON.stringify(value));
  } catch { /* best effort */ }
}
export function recallDraftVideo(key: string): import("./contracts").PendingVideo[] {
  try {
    const value = JSON.parse(readConversationSessionValue(PREFIX + "video:", key) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(video => video && typeof video.fileName === "string" && typeof video.destination?.id === "string")
      .map(video => hydrateAttachmentFile({...video, phase: video.phase === "ready" ? "validating" : "interrupted", error: "Select the file again, then press Send."}));
  } catch { return []; }
}
