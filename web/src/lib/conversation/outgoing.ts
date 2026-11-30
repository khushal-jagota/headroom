/** What a send needs before it goes, and how a failed request is read. What happens to a
 *  sent message afterwards belongs to the sent-message ledger (sentMessages/). */
import { ConversationWireError, type SentMessagePiece } from "./wire";
import { PlannerFetchError } from "../api";
import { SEND_REQUEST_LIMIT_MS } from "../requestLimit/config";

/** Whether a failed send was the server answering, and answering by refusing the request.
 *
 * That is the only failure that says this text got nowhere. A request that never reached
 * the server, and one the server fell over part-way through, both leave the question
 * open — the send may have landed, and its row may be on its way. The conversation wire
 * and the owner send routes (Ticket, Manager, Chief) fail through different error types;
 * both carry the status the server answered with, and neither carries one when no answer
 * came.
 */
export function theServerRefusedTheSend(error: unknown): boolean {
  if (!(error instanceof ConversationWireError) && !(error instanceof PlannerFetchError)) return false;
  const status = error.status;
  return status !== undefined && status >= 400 && status < 500;
}

/** Whether the server turned the send away because the machine the conversation runs on
 *  is away (the Ticket's execution admission: its refusal names the Ticket's locale and
 *  this machine's). Nothing reached the conversation, and nothing will until the machine
 *  is back, so the message is shown as not delivered rather than as an error. */
export type MachineOfflineRefusal = { reason: string; detail: string };
export function theMachineIsOfflineRefusal(error: unknown): MachineOfflineRefusal | null {
  if (!theServerRefusedTheSend(error)) return null;
  const detail = (error as { detail?: unknown }).detail;
  if (detail === null || typeof detail !== "object" || !("machine_locale" in detail)) return null;
  const locale = (detail as { locale?: unknown }).locale;
  return {
    reason: locale === "macos" ? "The Mac is offline" : "The machine is offline",
    detail: (error as Error).message
  };
}

/** A message's identity, minted before anything is sent.
 *
 * The id only has to be unique within one conversation, so it is the instant plus enough
 * randomness that two messages in the same millisecond are still two messages.
 */
export function mintSentMessageId(sentAtUnixMilliseconds = Date.now()): string {
  return `${sentAtUnixMilliseconds.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** How long a send waits for an answer before nobody is coming with one.
 *
 * Three minutes, and deliberately long. The largest send this system takes is ten
 * mebibytes of files and three of images, which base64 makes about eighteen megabytes on
 * the wire — around two and a half minutes of uploading on a poor uplink before the server
 * can answer at all. The slowest work behind a send after that is a cold backend starting,
 * or a running turn confirming that it stopped, and those take seconds.
 *
 * Erring long costs almost nothing. A message the record turns out to have stops being
 * drawn the moment the record is read again, so a wait that was merely slow puts itself
 * right. Erring short costs the one thing this module refuses to do anywhere else: it puts
 * a frightening sentence on a message that is about to turn out fine.
 */
export const SEND_DEADLINE_MILLISECONDS = 3 * 60 * 1000;

/** How long one send request waits for the server's answer.
 *
 * Words alone reach the server at once, so the request has the ordinary send limit. A
 * message that carries pictures or files can spend most of the long deadline above on
 * its upload, so it keeps that deadline. At the limit the request ends, and the message
 * says that the answer never came back.
 */
export function sendRequestLimitMs(content: readonly SentMessagePiece[]): number {
  return content.some((piece) => piece.piece === "image" || piece.piece === "file")
    ? SEND_DEADLINE_MILLISECONDS
    : SEND_REQUEST_LIMIT_MS;
}

