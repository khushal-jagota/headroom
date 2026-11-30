/** The one store of sent messages. A ledger is kept for the tab in sessionStorage, and a
 *  ledger that carries files keeps its bytes in IndexedDB, with a short pointer in
 *  sessionStorage. A person's words must survive a reload, so a message is saved before it
 *  goes. The byte limits for images and files in flight are counted here too. */
import { mediaSizeOf } from "../../mediaFrame";
import { MAX_CONVERSATION_MESSAGE_IMAGE_BYTES } from "../pendingImages";
import {
  MAX_CONVERSATION_MESSAGE_FILE_BYTES,
  base64DecodedByteCount as decodedFileByteCount,
  conversationFileMediaType
} from "../pendingFiles";
import { hydrateAttachmentFile } from "../videoUploads/updateHandoff";
import type { PendingAttachment } from "../videoUploads/contracts";
import type { MessagePiece, PromptDeliveryMode, SentMessagePiece } from "../wire";
import type { SentMessage, SentMessageFate } from "./fate";
import type { RunSelection } from "../composer";

const LEDGER_PREFIX = "panels.sent-messages.";
/** Review drafts keep their attachments in this store too, under their own keys. */
const DRAFT_PREFIX = "panels.conversation.outgoing.";
const DATABASE = "panels-conversation-outgoing";
const STORE = "messages";
/** Fields that name this page's own memory. A reload cannot use them. */
const LOCAL_ONLY = new Set(["file", "previewUrl", "localVideoUrl"]);

export type DurableStore = {
  read: (key: string) => Promise<unknown>;
  write: (key: string, value: unknown) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

let database: Promise<IDBDatabase> | null = null;
function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
  return database;
}
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}
async function transact(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<unknown> {
  const transaction = (await openDatabase()).transaction(STORE, mode);
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
  const result = await done(act(transaction.objectStore(STORE)));
  await completed;
  return result;
}
let fileStore: DurableStore = {
  read: key => transact("readonly", store => store.get(key)),
  write: async (key, value) => { await transact("readwrite", store => store.put(value, key)); },
  remove: async key => { await transact("readwrite", store => store.delete(key)); }
};
const tails = new Map<string, Promise<boolean>>();

/** Replace IndexedDB only inside a test. A real tab always uses its private database. */
export function setSentMessageFileStoreForTest(store: DurableStore): void {
  fileStore = store;
  tails.clear();
}

type Pointer = { storage: "indexed_db"; store_key: string; reservations: Reservation[] };
type Reservation = { message_id: string; image_bytes: number; file_bytes: number };

function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function pointerFrom(stored: string | null): Pointer | null {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored) as Partial<Pointer>;
    if (value?.storage !== "indexed_db" || typeof value.store_key !== "string" || !Array.isArray(value.reservations)) return null;
    return value as Pointer;
  } catch { return null; }
}

function serializable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (name, entry) => LOCAL_ONLY.has(name) ? undefined : entry));
}

/** One message as it is saved: live upload handles become their saved fields. */
function saved(message: SentMessage): unknown {
  const { composerAttempt, uploads, ...rest } = message;
  return serializable({
    ...rest,
    ...(uploads ? { uploads } : {}),
    ...(composerAttempt ? { composerAttempt: { ...composerAttempt,
      draftBeforeSend: { ...composerAttempt.draftBeforeSend, pendingVideos: undefined } } } : {})
  });
}

function carriesFiles(messages: readonly SentMessage[]): boolean {
  return messages.some(message => fileBytes(message) > 0
    || (message.composerAttempt?.draftBeforeSend.pendingFiles.length ?? 0) > 0);
}

async function write(key: string, messages: readonly SentMessage[]): Promise<boolean> {
  const sessionKey = LEDGER_PREFIX + key;
  const previous = pointerFrom(readSession(sessionKey));
  if (messages.length === 0) {
    try { window.sessionStorage.removeItem(sessionKey); } catch { return true; }
    if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
    return true;
  }
  const value = messages.map(saved);
  if (carriesFiles(messages)) {
    const storeKey = previous?.store_key ?? `${key}:${messages[0]!.messageId}`;
    try {
      await fileStore.write(storeKey, value);
      const pointer: Pointer = { storage: "indexed_db", store_key: storeKey, reservations: messages.map(reservationOf) };
      window.sessionStorage.setItem(sessionKey, JSON.stringify(pointer));
      return true;
    } catch { return false; }
  }
  try { window.sessionStorage.setItem(sessionKey, JSON.stringify(value)); }
  catch { return true; } // Words and pictures are saved where storage allows. A refusal keeps the live state.
  if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
  return true;
}

/** Save a ledger. Writes for one key run in order, and the answer says whether it held. */
export function saveSentMessages(key: string, messages: readonly SentMessage[]): Promise<boolean> {
  const next = (tails.get(key) ?? Promise.resolve(true)).then(() => write(key, messages));
  tails.set(key, next);
  return next.finally(() => { if (tails.get(key) === next) tails.delete(key); });
}

async function readStored(sessionKey: string): Promise<unknown[]> {
  const stored = readSession(sessionKey);
  const pointer = pointerFrom(stored);
  try {
    const value = pointer ? await fileStore.read(pointer.store_key) : stored === null ? [] : JSON.parse(stored);
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

/** What this tab saved under a ledger key. A request in flight when the page went away comes
 *  back as `checking`: home is asked what became of it. A send that never went waits for the
 *  person, unless an app update saved it to go by itself. */
export async function recallSentMessages(key: string): Promise<SentMessage[]> {
  await tails.get(key);
  return (await readStored(LEDGER_PREFIX + key)).flatMap(entry => {
    const message = sentMessageFrom(entry);
    return message ? [recalled(message)] : [];
  });
}

const KEPT_NOTE = "This message was kept in the browser. Try again or edit it before sending.";
export const REATTACH_NOTE = "Some attachments could not be saved. Select them again before sending.";

export function recalled(message: SentMessage): SentMessage {
  const uploads = message.uploads?.map(upload => hydrateAttachmentFile({ ...upload,
    phase: upload.phase === "ready" ? "ready" : "interrupted",
    error: upload.phase === "ready" ? undefined : "Select the file again, then press Send." }));
  const composerAttempt = message.composerAttempt && uploads
    ? { ...message.composerAttempt, draftBeforeSend: { ...message.composerAttempt.draftBeforeSend, pendingVideos: uploads } }
    : message.composerAttempt;
  let fate: SentMessageFate = message.fate;
  if (fate.kind === "sending") fate = { kind: "checking" };
  // A composer's send waits for the person after a reload, unless an app update saved it to
  // go by itself. A Review reply goes on by itself, as it always did.
  else if (fate.kind === "waiting" && !message.sentFrom) {
    const reattach = uploads?.some(upload => upload.phase !== "ready" && !upload.file);
    fate = message.resumeAfterUpdate && !reattach ? { kind: "waiting" } : { kind: "waiting", paused: reattach ? REATTACH_NOTE : KEPT_NOTE };
  }
  return { ...message, restored: true, fate, ...(uploads ? { uploads } : {}), ...(composerAttempt ? { composerAttempt } : {}) };
}

// --- reading a saved message back ------------------------------------------------------------

const MODES: readonly PromptDeliveryMode[] = ["queue", "send_now", "steer"];
const FATES = ["waiting", "sending", "checking", "no_answer", "accepted", "held", "delivered", "refused", "uncertain"];

function fateFrom(value: unknown): SentMessageFate | null {
  if (!value || typeof value !== "object") return null;
  const fate = value as Record<string, unknown>;
  if (typeof fate.kind !== "string" || !FATES.includes(fate.kind)) return null;
  if (fate.kind === "refused") return { kind: "refused", reason: typeof fate.reason === "string" ? fate.reason : "The message was not sent.",
    ...(typeof fate.detail === "string" ? { detail: fate.detail } : {}), ...(fate.machineOffline === true ? { machineOffline: true } : {}),
    ...(fate.local === true ? { local: true } : {}) };
  if (fate.kind === "held") return { kind: "held", heldPromptId: typeof fate.heldPromptId === "string" ? fate.heldPromptId : null,
    position: typeof fate.position === "number" ? fate.position : 0, count: typeof fate.count === "number" ? fate.count : 0,
    queueReason: typeof fate.queueReason === "string" ? fate.queueReason as never : null };
  if (fate.kind === "waiting") return typeof fate.paused === "string" ? { kind: "waiting", paused: fate.paused } : { kind: "waiting" };
  return { kind: fate.kind } as SentMessageFate;
}

/** A saved message, or null when it cannot be read. A pick or extra that cannot be read is
 *  dropped: the words a person handed over survive a stored value nobody can make sense of. */
export function sentMessageFrom(entry: unknown): SentMessage | null {
  if (!entry || typeof entry !== "object") return null;
  const held = entry as Record<string, unknown>;
  const fate = fateFrom(held.fate);
  if (typeof held.messageId !== "string" || held.messageId === "" || fate === null) return null;
  if (!Array.isArray(held.content)) return null;
  const content = held.content.flatMap(piece => { const read = sentMessagePieceFrom(piece); return read ? [read] : []; });
  if (content.length !== held.content.length) return null;
  if (typeof held.senderLabel !== "string" || typeof held.sentAtUnixMilliseconds !== "number") return null;
  const mode = held.mode === "run_when_free" ? "queue" : held.mode;
  if (!MODES.includes(mode as PromptDeliveryMode)) return null;
  const request = held.request && typeof held.request === "object" ? held.request as SentMessage["request"] : undefined;
  return {
    messageId: held.messageId,
    restored: true,
    conversationId: typeof held.conversationId === "string" ? held.conversationId : null,
    content, senderLabel: held.senderLabel, mode: mode as PromptDeliveryMode,
    sentAtUnixMilliseconds: held.sentAtUnixMilliseconds, fate,
    ...(request ? { request } : {}),
    ...(typeof held.displayMessageId === "string" ? { displayMessageId: held.displayMessageId } : {}),
    ...(typeof held.sentFrom === "string" ? { sentFrom: held.sentFrom } : {}),
    ...(Array.isArray(held.attachmentNames) && held.attachmentNames.every(name => typeof name === "string")
      ? { attachmentNames: held.attachmentNames as string[] } : {}),
    ...(held.queueWhilePending === true ? { queueWhilePending: true } : {}),
    ...runSelectionEntry(held),
    ...(Array.isArray(held.uploads) ? { uploads: held.uploads as PendingAttachment[] } : {}),
    ...(held.composerAttempt && typeof held.composerAttempt === "object" ? { composerAttempt: held.composerAttempt as SentMessage["composerAttempt"] } : {}),
    ...(held.resumeAfterUpdate === true ? { resumeAfterUpdate: true } : {})
  };
}

/** A stored pick, whole, or none. Earlier builds stored it as `picks` or as loose
 *  `picked*` fields. Only a stored backend and model together make a pick; anything less
 *  sends no pick, so the conversation keeps what it runs. */
function storedRunSelection(held: Record<string, unknown>): RunSelection | null {
  const picks = (held.picks ?? {}) as Record<string, unknown>;
  const stored = (held.runSelection ?? {
    backendKey: picks.backendKey ?? held.pickedBackend,
    model: picks.model ?? held.pickedModel,
    reasoningEffort: picks.reasoningEffort ?? held.pickedReasoningEffort ?? null
  }) as Record<string, unknown>;
  const { backendKey, model, reasoningEffort } = stored;
  if (typeof backendKey !== "string" || backendKey === "" || typeof model !== "string") return null;
  if (reasoningEffort !== null && typeof reasoningEffort !== "string") return null;
  return { backendKey, model, reasoningEffort };
}
export function runSelectionEntry(held: Record<string, unknown>): { runSelection?: RunSelection } {
  const runSelection = storedRunSelection(held);
  return runSelection === null ? {} : { runSelection };
}

export function sentMessagePieceFrom(value: unknown): SentMessagePiece | null {
  if (value === null || typeof value !== "object") return null;
  const piece = value as Record<string, unknown>;
  if ((piece.piece === "video_upload" || piece.piece === "attachment_upload") && typeof piece.upload_id === "string" && piece.upload_id !== "") {
    // A picture's or video's measured size stays with it, so a message sent after a restore keeps its box.
    return { piece: piece.piece, upload_id: piece.upload_id, ...(mediaSizeOf(piece as { width?: number; height?: number }) ?? {}) };
  }
  if (piece.piece === "text") return typeof piece.text === "string" ? { piece: "text", text: piece.text } : null;
  if (piece.piece === "file" && typeof piece.data === "string" && piece.data !== "" && typeof piece.media_type === "string"
    && typeof piece.file_name === "string" && piece.file_name !== "" && conversationFileMediaType(piece.file_name) === piece.media_type) {
    return { piece: "file", data: piece.data, media_type: piece.media_type, file_name: piece.file_name };
  }
  if (piece.piece !== "image" || typeof piece.data !== "string" || piece.data === "" || typeof piece.media_type !== "string"
    || !piece.media_type.toLowerCase().startsWith("image/") || (piece.file_name !== undefined && typeof piece.file_name !== "string")) return null;
  return { piece: "image", data: piece.data, media_type: piece.media_type, ...(piece.file_name === undefined ? {} : { file_name: piece.file_name }) };
}

// --- Review draft attachments ----------------------------------------------------------------

/** Keep a Review draft's attachments for the tab. Files go to IndexedDB, as sends do. */
export function saveDraftPieces(key: string, pieces: readonly SentMessagePiece[]): Promise<boolean> {
  const sessionKey = DRAFT_PREFIX + key;
  const next = (tails.get(sessionKey) ?? Promise.resolve(true)).then(async () => {
    const previous = pointerFrom(readSession(sessionKey));
    const value = pieces.length ? [{ messageId: "draft", content: pieces }] : [];
    if (!value.length) {
      try { window.sessionStorage.removeItem(sessionKey); } catch { /* best effort */ }
      if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
      return true;
    }
    if (pieces.some(piece => piece.piece === "file")) {
      const storeKey = previous?.store_key ?? `${key}:draft`;
      try {
        await fileStore.write(storeKey, value);
        window.sessionStorage.setItem(sessionKey, JSON.stringify({ storage: "indexed_db", store_key: storeKey, reservations: [] }));
        return true;
      } catch { return false; }
    }
    try { window.sessionStorage.setItem(sessionKey, JSON.stringify(value)); } catch { return true; }
    if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
    return true;
  });
  tails.set(sessionKey, next);
  return next.finally(() => { if (tails.get(sessionKey) === next) tails.delete(sessionKey); });
}

export async function readDraftPieces(key: string): Promise<SentMessagePiece[]> {
  await tails.get(DRAFT_PREFIX + key);
  const [first] = await readStored(DRAFT_PREFIX + key);
  const content = (first as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content.flatMap(piece => { const read = sentMessagePieceFrom(piece); return read ? [read] : []; }) : [];
}

// --- the byte limits for messages in flight --------------------------------------------------

const imageReservations = new Map<string, number>();
const fileReservations = new Map<string, number>();
let scanned = false;

function bytesOf(data: string): number {
  if (data === "") return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor(data.length / 4) * 3 - padding;
}
function piecesOf(message: Pick<SentMessage, "content">): readonly (MessagePiece | SentMessagePiece)[] { return message.content; }
export function imageBytes(message: Pick<SentMessage, "content">): number {
  return piecesOf(message).reduce((total, piece) => total + (piece.piece === "image" && "data" in piece ? bytesOf(piece.data) : 0), 0);
}
export function fileBytes(message: Pick<SentMessage, "content">): number {
  return piecesOf(message).reduce((total, piece) => total + (piece.piece === "file" && "data" in piece ? decodedFileByteCount(piece.data) : 0), 0);
}
function reservationOf(message: SentMessage): Reservation {
  return { message_id: message.messageId, image_bytes: imageBytes(message), file_bytes: fileBytes(message) };
}

/** A tab that reloaded still holds the bytes it saved, so they count from the start. */
function scanSavedLedgers(): void {
  if (scanned) return;
  scanned = true;
  try {
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (!key?.startsWith(LEDGER_PREFIX)) continue;
      const stored = readSession(key);
      const pointer = pointerFrom(stored);
      const reservations = pointer ? pointer.reservations : (() => {
        try { const value = JSON.parse(stored ?? "[]"); return Array.isArray(value) ? value.flatMap(entry => {
          const message = sentMessageFrom(entry); return message ? [reservationOf(message)] : []; }) : []; } catch { return []; }
      })();
      for (const reservation of reservations) {
        imageReservations.set(reservation.message_id, reservation.image_bytes);
        fileReservations.set(reservation.message_id, reservation.file_bytes);
      }
    }
  } catch { /* Storage is an aid to recall. The live tab still counts its own sends. */ }
}

/** Count a message's images and files against the limits, or say which limit it passes. */
export function reserveBytes(message: Pick<SentMessage, "messageId" | "content">): "images" | "files" | null {
  scanSavedLedgers();
  if (imageReservations.has(message.messageId)) return null;
  const sum = (map: Map<string, number>) => [...map.values()].reduce((total, value) => total + value, 0);
  const images = imageBytes(message);
  const files = fileBytes(message);
  if (sum(imageReservations) + images > MAX_CONVERSATION_MESSAGE_IMAGE_BYTES) return "images";
  if (sum(fileReservations) + files > MAX_CONVERSATION_MESSAGE_FILE_BYTES) return "files";
  imageReservations.set(message.messageId, images);
  fileReservations.set(message.messageId, files);
  return null;
}

export function releaseBytes(messageId: string): void {
  imageReservations.delete(messageId);
  fileReservations.delete(messageId);
}

/** Test isolation for the tab-local counts. A real tab resets them by ending. */
export function resetSentMessageBytesForTest(): void {
  imageReservations.clear();
  fileReservations.clear();
  scanned = false;
}
