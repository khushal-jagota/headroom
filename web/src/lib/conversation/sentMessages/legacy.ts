/** Messages that the build before the sent-message ledger saved for this tab.
 *
 * The page that deploys the ledger can still hold them: a queued send kept across an app
 * update, a send waiting for its answer, or a Review reply still being checked. They are
 * read once into the ledger, and their old keys are removed. This file can go one release
 * after the ledger ships, when no tab can hold the old keys any more. */
import type { PendingAttachment } from "../videoUploads/contracts";
import type { ComposerSendAttempt } from "../../../components/conversation/composer/draftTransaction";
import type { PromptDeliveryMode } from "../wire";
import { KEPT_NOTE, recalled, runSelectionEntry, sentMessagePieceFrom } from "./store";
import type { SentMessage, SentMessageFate } from "./fate";
import { NOT_DELIVERED } from "./fate";
import { previousManagerKey } from "../managerPersistence";

const OUTGOING_PREFIX = "panels.conversation.outgoing.";
const COMPOSER_PREFIX = "panels:composer-local-sends:";
const DATABASE = "panels-conversation-outgoing";

type LegacySources = {
  /** Old conversation keys: the conversation id and the owner's key. */
  conversationKeys?: readonly { key: string; conversationId: string | null }[];
  /** The composer's old draft key for its send queue. */
  composerKey?: string;
  review?: { payloadKey: string; metadataKey: string; legacyConversationId?: string; sentFrom: string };
};

function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}

async function readOldRecords(key: string): Promise<unknown[]> {
  const stored = readSession(OUTGOING_PREFIX + key);
  if (stored === null) return [];
  try {
    const value = JSON.parse(stored);
    if (Array.isArray(value)) return value;
    if (value?.storage !== "indexed_db" || typeof value.store_key !== "string" || typeof indexedDB === "undefined") return [];
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains("messages")) request.result.createObjectStore("messages"); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise<unknown>((resolve, reject) => {
      const request = database.transaction("messages", "readonly").objectStore("messages").get(value.store_key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return Array.isArray(records) ? records : [];
  } catch { return []; }
}

function oldFate(held: Record<string, unknown>): SentMessageFate {
  if (held.accepted === true) return { kind: "delivered" };
  const refusal = held.refusal as { reason?: string; detail?: string } | undefined;
  switch (held.knownFate) {
    case "accepted_for_delivery": return { kind: "accepted" };
    case "waiting_for_the_agent": return { kind: "held", heldPromptId: null, position: 0, count: 0, queueReason: null };
    case "answer_never_came_back": return { kind: "no_answer" };
    case "machine_offline": return { kind: "refused", reason: refusal?.reason ?? "The machine is offline", detail: refusal?.detail ?? "", machineOffline: true };
    case "not_sent": return { kind: "refused", reason: typeof held.failureNote === "string" ? held.failureNote : NOT_DELIVERED };
    case "agent_unconfirmed": return { kind: "uncertain" };
    default: return { kind: "sending" };
  }
}

function oldMessage(entry: unknown, conversationId: string | null, extra: Partial<SentMessage> = {}): SentMessage | null {
  if (!entry || typeof entry !== "object") return null;
  const held = entry as Record<string, unknown>;
  if (typeof held.messageId !== "string" || !Array.isArray(held.content) || typeof held.sentAtUnixMilliseconds !== "number") return null;
  const content = held.content.flatMap(piece => { const read = sentMessagePieceFrom(piece); return read ? [read] : []; });
  const mode = (held.mode === "run_when_free" ? "queue" : held.mode) as PromptDeliveryMode;
  const target = (held.sendTarget ?? {}) as Record<string, unknown>;
  const settledIn = typeof held.settledConversationId === "string" ? held.settledConversationId
    : typeof target.conversation_id === "string" ? target.conversation_id : conversationId;
  const senderLabel = typeof held.senderLabel === "string" ? held.senderLabel : "owner";
  return {
    messageId: held.messageId, restored: true, conversationId: settledIn, content, senderLabel, mode,
    sentAtUnixMilliseconds: held.sentAtUnixMilliseconds, fate: oldFate(held),
    request: {
      conversation_id: (target.conversation_id as string | null | undefined) ?? settledIn,
      sender_label: senderLabel, mode, sender_message_id: held.messageId, sent_at_unix_milliseconds: held.sentAtUnixMilliseconds,
      ...(typeof target.backend_key === "string" ? { backend_key: target.backend_key } : {}),
      ...(typeof target.model === "string" ? { model: target.model } : {}),
      ...(target.reasoning_effort === null || typeof target.reasoning_effort === "string" ? { reasoning_effort: target.reasoning_effort as string | null } : {}),
      ...(typeof held.reconcilesSequence === "number" ? { reconciles_sequence: held.reconcilesSequence } : {}),
      ...(typeof held.ownerReadThroughSequence === "number" ? { owner_read_through_sequence: held.ownerReadThroughSequence } : {})
    },
    ...(typeof held.displayMessageId === "string" ? { displayMessageId: held.displayMessageId } : {}),
    ...(held.queueWhilePending === true ? { queueWhilePending: true } : {}),
    ...runSelectionEntry(held),
    ...extra
  };
}

function composerEntries(key: string): SentMessage[] {
  try {
    const entries: unknown = JSON.parse(readSession(COMPOSER_PREFIX + key) ?? "[]");
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
      const context = entry?.context;
      const attempt = entry?.attempt as ComposerSendAttempt | undefined;
      if (typeof context?.messageId !== "string" || !attempt?.draftBeforeSend || !Array.isArray(attempt.content)) return [];
      const sentAt = typeof entry.sentAtUnixMilliseconds === "number" ? entry.sentAtUnixMilliseconds : Date.now();
      const mode = entry.mode as PromptDeliveryMode;
      const uploads = (attempt.draftBeforeSend.pendingVideos ?? []) as PendingAttachment[];
      const content = attempt.content.filter(piece => piece.piece !== "video_upload" && piece.piece !== "attachment_upload");
      const message: SentMessage = {
        messageId: context.messageId, restored: true, conversationId: context.expectedConversationId ?? null,
        content, senderLabel: "owner", mode, sentAtUnixMilliseconds: sentAt,
        request: { conversation_id: context.expectedConversationId ?? null, sender_label: "owner", mode,
          sender_message_id: context.messageId, sent_at_unix_milliseconds: sentAt },
        // An attempt saved by an earlier build carries its pick as loose run values.
        ...runSelectionEntry({ runSelection: attempt.carriedRunSelection ?? undefined,
          picks: (attempt as { carriedRunValues?: unknown }).carriedRunValues }),
        ...(context.queueWhilePending ? { queueWhilePending: true } : {}),
        uploads, composerAttempt: attempt,
        // A send an earlier build kept without going waits for the person, unless an app update
        // saved it to go by itself.
        fate: entry.phase === "dispatching" ? { kind: "sending" } : entry.resumeAfterUpdate ? { kind: "waiting" } : { kind: "waiting", paused: KEPT_NOTE }
      };
      return [message];
    });
  } catch { return []; }
}

async function reviewEntries(source: NonNullable<LegacySources["review"]>): Promise<SentMessage[]> {
  let metadata: unknown[];
  try {
    const raw = readSession(source.metadataKey);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    metadata = Array.isArray(parsed) ? parsed : [parsed];
  } catch { return []; }
  const payloads = new Map((await readOldRecords(source.payloadKey)).flatMap(entry => {
    const id = (entry as { messageId?: unknown })?.messageId;
    return typeof id === "string" ? [[id, entry] as const] : [];
  }));
  const seen = new Set<string>();
  const messages: SentMessage[] = [];
  for (const value of metadata) {
    const meta = value as { messageId?: unknown; conversationId?: unknown; localRefusal?: unknown; pendingUploads?: unknown; attachmentOnlyMessage?: unknown };
    if (typeof meta?.messageId !== "string" || seen.has(meta.messageId)) continue;
    seen.add(meta.messageId);
    const conversationId = typeof meta.conversationId === "string" ? meta.conversationId : null;
    const uploads = Array.isArray(meta.pendingUploads) ? meta.pendingUploads as PendingAttachment[] : undefined;
    const payload = payloads.get(meta.messageId) ?? (uploads?.length ? meta.attachmentOnlyMessage : undefined);
    const fate: SentMessageFate = typeof meta.localRefusal === "string" ? { kind: "refused", reason: meta.localRefusal, local: true }
      : uploads ? { kind: "waiting" } : { kind: "sending" };
    const message = oldMessage(payload, conversationId, { sentFrom: source.sentFrom, fate, ...(uploads ? { uploads } : {}) });
    if (message) messages.push(message);
    payloads.delete(meta.messageId);
  }
  if (source.legacyConversationId !== undefined) {
    for (const payload of payloads.values()) {
      const message = oldMessage(payload, source.legacyConversationId, { sentFrom: source.sentFrom, fate: { kind: "sending" } });
      if (message) messages.push(message);
    }
  }
  return messages;
}

/** Read the old keys into ledger messages, and a way to remove those keys once the ledger
 *  holds what they held. */
export async function importLegacySentMessages(sources: LegacySources): Promise<{ messages: SentMessage[]; forget: () => void }> {
  const messages: SentMessage[] = [];
  const keys: string[] = [];
  for (const { key, conversationId } of sources.conversationKeys ?? []) {
    for (const source of new Set([previousManagerKey(key), key])) {
      if (readSession(OUTGOING_PREFIX + source) === null) continue;
      keys.push(OUTGOING_PREFIX + source);
      for (const entry of await readOldRecords(source)) {
        const message = oldMessage(entry, conversationId);
        if (message) messages.push(message);
      }
    }
  }
  if (sources.composerKey !== undefined) {
    for (const source of new Set([previousManagerKey(sources.composerKey), sources.composerKey])) {
      if (readSession(COMPOSER_PREFIX + source) === null) continue;
      keys.push(COMPOSER_PREFIX + source);
      messages.push(...composerEntries(source));
    }
  }
  if (sources.review && readSession(sources.review.metadataKey) !== null) {
    keys.push(sources.review.metadataKey, OUTGOING_PREFIX + sources.review.payloadKey);
    messages.push(...await reviewEntries(sources.review));
  }
  const unique = new Map(messages.map(message => [message.messageId, recalled(message)]));
  return {
    messages: [...unique.values()],
    forget: () => { for (const key of keys) { try { window.sessionStorage.removeItem(key); } catch { /* best effort */ } } }
  };
}

