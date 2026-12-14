import { fetchJson } from "../api";
import { scheduleScreenRefresh } from "../changeStream";
import { mutateJson } from "../mutate";
import { sendRequestLimitMs } from "./outgoing";
import type { DeliveredMessage, OwnerSendBody, OwnerSendOutcome } from "./wire";

export type SendOwner = { kind: "chief" | "manager" | "ticket"; id: string };

export function ownerSendPath(owner: SendOwner): string {
  if (owner.kind === "chief") return "/api/chief/conversation/send";
  const category = owner.kind === "manager" ? "managers" : "tickets";
  return `/api/${category}/${encodeURIComponent(owner.id)}/conversation/send`;
}

/** The response ends the send. The conversation tail and application change stream
 * reconcile reads independently. Attachment uploads retain their longer deadline. */
export function postOwnerSend(path: string, body: OwnerSendBody): Promise<DeliveredMessage> {
  return mutateJson<DeliveredMessage>(path, {
    method: "POST",
    body,
    allowLive: body.conversation_id !== null && body.content.every(piece => piece.piece === "text"),
    limitMs: sendRequestLimitMs(body.content)
  }, body.conversation_id === null ? undefined : scheduleScreenRefresh);
}

/** What home knows about one owner message, or null when it does not know the ID. */
export async function readOwnerSend(
  owner: SendOwner,
  messageId: string,
  signal?: AbortSignal
): Promise<OwnerSendOutcome | null> {
  const query = new URLSearchParams({ owner_kind: owner.kind, owner_id: owner.id });
  const { outcome } = await fetchJson<{ outcome: OwnerSendOutcome | null }>(
    `/api/conversation/owner-sends/${encodeURIComponent(messageId)}?${query}`,
    { cache: "no-store", signal }
  );
  return outcome;
}
