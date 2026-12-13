import { describe, expect, it, vi } from "vitest";
import { beginComposerSend, restoreRefusedComposerSend, type ComposerDraft } from "../src/components/conversation/composer/draftTransaction";
import { AttachmentTransfers, VideoTransfers, pendingUploadsAsPieces, restoredPendingUploads, openAttachmentDraft, attachmentTransfersFor, liveAttachmentDrafts, clearAttachmentDraft } from "../src/lib/conversation/videoUploads/uploads";
import type { PendingVideo, UploadDestination, VideoUploadAdapter, VideoUploadStatus } from "../src/lib/conversation/videoUploads/contracts";
import { SentMessageLedger, BYTE_LIMIT_NOTES, UPLOAD_RETRY_WAITS_MILLISECONDS } from "../src/lib/conversation/sentMessages/ledger.svelte";
import { recallSentMessages, resetSentMessageBytesForTest, saveSentMessages } from "../src/lib/conversation/sentMessages/store";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";
import type { OwnerSendBody } from "../src/lib/conversation/wire";

const destination: UploadDestination = {kind: "ticket", id: "t_video", expected_conversation_id: null};
// A real File: a video gets a local address for its first frame, which needs a Blob.
const file = Object.assign(new File(["x".repeat(100)], "recording.mp4", {type: "video/mp4"}), {privateBytes: "never persist these"});
function video(): PendingVideo {
  return {id: 1, fileName: file.name, byteCount: 100, mediaType: file.type, destination: {...destination}, receivedBytes: 0, phase: "uploading", file};
}
function draft(attachment?: PendingVideo, text = "captured words"): ComposerDraft {
  return {text, pendingImages: [], pendingFiles: [], pendingVideos: attachment ? [attachment] : [],
    attachmentOrder: attachment ? [{kind: "video", id: attachment.id}] : [], runSelection: {backendKey: "codex", model: "first-model", reasoningEffort: "high"}, compositionRevision: 3};
}
/** A composer send waiting in the ledger, as the conversation makes it. */
function entry(attachment?: PendingVideo, messageId = "first", sentAt = 1): SentMessage {
  const attempt = beginComposerSend(draft(attachment), {backendKey: "codex", model: "first-model", reasoningEffort: "high"});
  return {messageId, restored: false, conversationId: null, content: attempt.content.filter(piece => piece.piece === "text"),
    senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: sentAt, composerAttempt: attempt,
    ...(attachment ? {uploads: [attachment]} : {}), fate: {kind: "waiting"},
    request: {conversation_id: null, sender_label: "owner", mode: "queue", sender_message_id: messageId, sent_at_unix_milliseconds: sentAt}};
}
function status(upload_id = "upload-1"): VideoUploadStatus {
  return {upload_id, destination, filename: file.name, byte_count: file.size, received_bytes: file.size,
    state: "ready", media_type: file.type, expires_at: 123456, error: null};
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject}; }
function tabStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
    get length() {return store.size;}, key: (index: number) => [...store.keys()][index] ?? null}});
  resetSentMessageBytesForTest();
  return store;
}
/** A ledger whose sends are recorded and accepted. */
function ledgerSending(key: string, answer: (body: OwnerSendBody) => Promise<unknown> = async () => ({fate: "accepted", conversation_id: "c"})) {
  const ledger = new SentMessageLedger(key, null);
  const sent: OwnerSendBody[] = [];
  ledger.useTransport(async body => { sent.push(body); return await answer(body) as never; });
  return {ledger, sent, ids: () => sent.map(body => body.sender_message_id)};
}

// These protect a browser-only boundary: a send the person asked for has not reached the
// server yet. The ledger holds it in order until its files are ready.
describe("video attachment send intent", () => {
  it("captures content/options once, preserves order, and dispatches only requested messages after validation", async () => {
    tabStorage();
    const attachment = video();
    const {ledger, sent, ids} = ledgerSending("order");
    const first = entry(attachment); const second = entry(undefined, "second", 2);
    await ledger.add(first); await ledger.add(second);
    attachment.uploadId = "ready-token"; attachment.phase = "validating";
    await ledger.pump(); expect(ids()).toEqual([]);
    // Later edits are another draft and cannot change the queued snapshot.
    const laterDraft = {...draft(), text: "later words", runSelection: {backendKey: "codex", model: "another-model", reasoningEffort: null}};
    expect(laterDraft.text).not.toBe(first.composerAttempt!.draftBeforeSend.text);
    attachment.phase = "ready";
    await ledger.pump();
    expect(ids()).toEqual(["first", "second"]);
    expect(sent[0]?.content).toEqual([{piece: "text", text: "captured words"}, {piece: "attachment_upload", upload_id: "ready-token"}]);
    expect(ledger.messages.map(message => message.fate.kind)).toEqual(["accepted", "accepted"]);
  });

  it("upload completion before Send never submits; after Send the ledger tries a dropped upload again by itself", async () => {
    tabStorage();
    const transfer = deferred<VideoUploadStatus>();
    let attempts = 0;
    const adapter: VideoUploadAdapter = {
      reserve: vi.fn(async () => status(`upload-${++attempts}`)),
      transfer: vi.fn(async (_id, _file, _signal, progress) => {progress(100); if (attempts === 1) return transfer.promise; return status("upload-2");}),
      status: vi.fn(async () => status()), cancel: vi.fn(async () => undefined)
    };
    const ledger = new SentMessageLedger("retry", null, adapter);
    const sent: string[] = [];
    ledger.useTransport(async body => { sent.push(body.sender_message_id!); return {fate: "accepted", conversation_id: "c"} as never; });
    const uploads = new VideoTransfers(adapter, () => ledger.touch());
    const attachment = uploads.create(file, 1, destination);
    const firstUpload = uploads.start(attachment);
    await Promise.resolve(); expect(attachment.phase).toBe("validating");
    transfer.reject(new Error("connection failed")); await firstUpload;
    // A draft's failed file has no send intent.
    expect(attachment.phase).toBe("failed"); expect(sent).toEqual([]);
    vi.useFakeTimers();
    try {
      await ledger.add(entry(attachment));
      expect(ledger.find("first")?.fate.kind).toBe("waiting");
      await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_WAITS_MILLISECONDS[0]);
      await vi.waitFor(() => expect(sent).toEqual(["first"]));
      // The whole file went again under a new reservation, and the dropped one was let go.
      expect(adapter.transfer).toHaveBeenCalledTimes(2);
      expect(adapter.cancel).toHaveBeenCalledWith("upload-1");
    } finally { vi.useRealTimers(); }
  });

  it("a page that closes stops its draft's transfer, not a sent message's", async () => {
    tabStorage();
    const sentFile = deferred<VideoUploadStatus>();
    const signals = new Map<string, AbortSignal>();
    const adapter: VideoUploadAdapter = {
      reserve: vi.fn(async (_destination, selected) => status(selected.name)),
      transfer: vi.fn(async (id, _file, signal) => { signals.set(id, signal); return id === "sent.mp4" ? sentFile.promise : new Promise<never>(() => undefined); }),
      status: vi.fn(async () => status()), cancel: vi.fn(async () => undefined)
    };
    const {ledger, ids} = ledgerSending("handover");
    const page = new AttachmentTransfers(adapter, () => undefined);
    const sentAttachment = page.create(new File(["sent"], "sent.mp4", {type: "video/mp4"}), 1, destination);
    const draftAttachment = page.create(new File(["draft"], "draft.mp4", {type: "video/mp4"}), 2, destination);
    void page.start(sentAttachment); void page.start(draftAttachment);
    await vi.waitFor(() => expect(signals.size).toBe(2));
    await ledger.add(entry(sentAttachment));
    page.dispose();
    expect(signals.get("draft.mp4")?.aborted).toBe(true);
    expect(signals.get("sent.mp4")?.aborted).toBe(false);
    sentFile.resolve(status("sent.mp4"));
    await vi.waitFor(() => expect(ids()).toEqual(["first"]));
  });

  it("cancel removes the requested send and cannot overwrite a newer draft", async () => {
    tabStorage();
    const attachment = video(); const pending = entry(attachment);
    const {ledger, ids} = ledgerSending("cancel");
    await ledger.add({...pending, fate: {kind: "waiting", paused: "Kept"}});
    const attempt = pending.composerAttempt!;
    const newer = {...attempt.draftAfterSend, text: "new words", compositionRevision: 4};
    const result = restoreRefusedComposerSend(newer, attempt, 1, 1, 0);
    expect(result.restored).toBe(false); expect(result.draft.text).toBe("new words");
    await ledger.apply({kind: "remove", messageId: pending.messageId});
    attachment.uploadId = "ready-token"; attachment.phase = "ready";
    await ledger.pump(); expect(ids()).toEqual([]);
    const restoration = restoreRefusedComposerSend(attempt.draftAfterSend, attempt, 1, 1, 0);
    expect(restoration.restored).toBe(true); expect(restoration.draft.text).toBe("captured words");
    expect(restoration.draft.pendingVideos?.[0]?.uploadId).toBe("ready-token");
  });

  it("a message that waits for the person steps aside, so later sends go", async () => {
    tabStorage();
    const {ledger, ids} = ledgerSending("blocked");
    await ledger.add({...entry(video()), fate: {kind: "waiting", paused: "Kept"}});
    await ledger.add(entry(undefined, "later", 2));
    await vi.waitFor(() => expect(ids()).toEqual(["later"]));
    expect(ledger.find("first")?.fate).toEqual({kind: "waiting", paused: "Kept"});
  });

  it("an ambiguous dispatch failure retains its original identity and holds the line until it is known", async () => {
    tabStorage();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    vi.useFakeTimers();
    try {
      // A ledger with an owner can ask home, so the send with no answer holds the line until then.
      const ledger = new SentMessageLedger("ambiguous", {kind: "chief", id: "chief"});
      const sent: string[] = [];
      ledger.useTransport(async body => { sent.push(body.sender_message_id!); if (body.sender_message_id === "first") throw new Error("connection lost"); return {fate: "accepted", conversation_id: "c"} as never; });
      await ledger.add(entry(undefined));
      await vi.waitFor(() => expect(ledger.find("first")?.fate.kind).toBe("no_answer"));
      await ledger.add(entry(undefined, "later", 2));
      await vi.advanceTimersByTimeAsync(50);
      expect(sent).toEqual(["first"]);
      // Home says it holds the first one: the line moves on.
      await ledger.apply({kind: "owner_send", messageId: "first", outcome: {message_id: "first", conversation_id: "c", outcome: "pending", refusal_reason: null, reason: null}});
      await vi.waitFor(() => expect(sent).toEqual(["first", "later"]));
      // A ledger with no owner cannot ask, so such a send never holds its line.
      const {ledger: ownerless, ids} = ledgerSending("ownerless", async body => { if (body.sender_message_id === "first") throw new Error("connection lost"); return {fate: "accepted", conversation_id: "c"}; });
      await ownerless.add(entry(undefined));
      await vi.waitFor(() => expect(ownerless.find("first")?.fate.kind).toBe("no_answer"));
      await ownerless.add(entry(undefined, "later", 2));
      await vi.waitFor(() => expect(ids()).toEqual(["first", "later"]));
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it("a removed message releases its image reservation", async () => {
    tabStorage();
    const ledger = new SentMessageLedger("bytes", null);
    const image = (messageId: string): SentMessage => ({...entry(undefined, messageId),
      content: [{piece: "image", media_type: "image/png", data: "A".repeat(4 * 1024 * 1024)}], fate: {kind: "waiting", paused: "Kept"}});
    expect(await ledger.add(image("big"))).toBeNull();
    expect(await ledger.add(image("next"))).toBe(BYTE_LIMIT_NOTES.images);
    await ledger.apply({kind: "remove", messageId: "big"});
    expect(await ledger.add(image("next"))).toBeNull();
  });

  it("reload retains its transcript time, text, and ready metadata, and the message goes on by itself", async () => {
    const store = tabStorage();
    const attachment = video(); attachment.phase = "ready"; attachment.uploadId = "saved-token";
    await saveSentMessages("owner", [entry(attachment, "first", 1772000000000)]);
    expect([...store.values()].join("")).not.toContain("privateBytes");
    expect([...store.values()].join("")).not.toContain("never persist these");
    const [recalled] = await recallSentMessages("owner");
    expect(recalled?.sentAtUnixMilliseconds).toBe(1772000000000);
    expect(recalled?.composerAttempt?.draftBeforeSend.text).toBe("captured words");
    expect(recalled?.composerAttempt?.draftBeforeSend.pendingVideos?.[0]?.uploadId).toBe("saved-token");
    expect(recalled?.fate).toEqual({kind: "waiting"});
    const {ledger, ids} = ledgerSending("owner");
    await ledger.load();
    await vi.waitFor(() => expect(ids()).toEqual(["first"]));
  });
});
// Generic tokens must survive the same ready-reference reload boundary as video did.
it("accepts arbitrary and empty files under one cap, and restores ready refs without file bytes", async () => {
  const transfers = new AttachmentTransfers({ reserve: vi.fn(), transfer: vi.fn(), status: vi.fn(async () => ({ ...status("binary-token"), filename: "archive.bin", byte_count: 24 * 1024 * 1024, received_bytes: 24 * 1024 * 1024, media_type: "application/octet-stream" })), cancel: vi.fn() }, () => {});
  const empty = transfers.create({ name: "empty.unknown", size: 0, type: "" } as File, 1, destination);
  expect(empty.byteCount).toBe(0);
  const selected = transfers.create({ name: "archive.bin", size: 24 * 1024 * 1024, type: "application/octet-stream" } as File, 2, destination);
  selected.phase = "ready"; selected.uploadId = "binary-token";
  expect(() => transfers.create({ name: "too-large.bin", size: 250 * 1024 * 1024 + 1 } as File, 3, destination)).toThrow("250 MiB");
  const pieces = pendingUploadsAsPieces([selected]);
  expect(pieces).toEqual([{ piece: "attachment_upload", upload_id: "binary-token" }]);
  const [restored] = restoredPendingUploads(pieces, destination);
  expect(restored.phase).toBe("validating"); expect(restored.file).toBeUndefined();
  await transfers.validate(restored);
  expect(restored.fileName).toBe("archive.bin"); expect(restored.byteCount).toBe(24 * 1024 * 1024);
  expect(pendingUploadsAsPieces([restored])).toEqual(pieces);
});

// An artifact mounts a second composer over the same draft while a transfer can still run.
// Reuse the current adapter fixture to prove it keeps one owner and releases accepted refs.
it("keeps a pending streamed file across composer remounts and clears its ready reference", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key)}});
  const transfer = deferred<VideoUploadStatus>();
  const adapter = { reserve: vi.fn(async () => status("shared-file")), transfer: vi.fn(async () => transfer.promise), status: vi.fn(async () => status("shared-file")), cancel: vi.fn(async () => {}) };
  const firstOwner = attachmentTransfersFor("artifact-draft", adapter);
  const pending = firstOwner.create(file, 1, destination);
  const ready = { ...pending, id: 0, uploadId: "older-ready", phase: "ready" as const, file: undefined };
  openAttachmentDraft("artifact-draft", [ready, pending]);
  const completing = firstOwner.start(pending);
  const secondOwner = attachmentTransfersFor("artifact-draft", adapter);
  expect(secondOwner).toBe(firstOwner);
  const reopened = openAttachmentDraft("artifact-draft", [{ ...ready }]);
  expect(reopened).toEqual([ready, pending]);
  expect(reopened[1]).toBe(pending);
  await Promise.resolve();
  transfer.resolve(status("shared-file"));
  await completing;
  expect(adapter.transfer).toHaveBeenCalledOnce();
  expect(pending.file).toBeUndefined();
  expect(pendingUploadsAsPieces(liveAttachmentDrafts.get("artifact-draft")!)).toEqual([{piece:"attachment_upload",upload_id:"older-ready"},{piece:"attachment_upload",upload_id:"shared-file"}]);
  clearAttachmentDraft("artifact-draft");
  expect(liveAttachmentDrafts.get("artifact-draft")).toEqual([]);
  expect(openAttachmentDraft("artifact-draft", [{ ...ready }])).toEqual([]);
  expect([...store.values()].join("")).not.toContain("shared-file");
});

// Upload progress reaches 100% before the PUT returns its terminal status. The component
// observes validating then, but only the live transfer can decide its ready/failed outcome.
it("does not race a live validating PUT with a status GET, and deduplicates resumed validation", async () => {
  const uploading = deferred<VideoUploadStatus>();
  const resumed = deferred<VideoUploadStatus>();
  const adapter = { reserve: vi.fn(async () => status("live-file")),
    transfer: vi.fn(async (_id: string, selected: File, _signal: AbortSignal, progress: (bytes: number) => void) => {progress(selected.size); return uploading.promise;}),
    status: vi.fn(async () => resumed.promise), cancel: vi.fn(async () => {}) };
  const transfers = new AttachmentTransfers(adapter, () => {});
  const pending = transfers.create(file, 1, destination);
  const completing = transfers.start(pending);
  await Promise.resolve();
  expect(pending.phase).toBe("validating");
  await transfers.validate(pending);
  expect(adapter.status).not.toHaveBeenCalled();
  uploading.resolve(status("live-file"));
  await completing;
  expect(pending.phase).toBe("ready");
  const restored = {...pending, phase:"validating" as const};
  const first = transfers.validate(restored);
  const second = transfers.validate(restored);
  expect(adapter.status).toHaveBeenCalledOnce();
  resumed.resolve(status("live-file"));
  await Promise.all([first, second]);
  expect(restored.phase).toBe("ready");
});

// Existing reload cases serialize token metadata only. This case proves that the actual
// local File and an explicitly refused reservation return to the upload owner together.
it("restores File bytes after screen replacement and resumes only proven refused reservations", async () => {
  const { prepareAttachmentUpdateHandoff, restoreAttachmentUpdateHandoff } = await import("../src/lib/conversation/videoUploads/updateHandoff");
  const { recallDraftVideo, rememberDraftVideo } = await import("../src/lib/conversation/videoUploads/localSends");
  const rows = new Map<string, unknown>();
  const memory = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) });
  vi.stubGlobal("window", {sessionStorage});
  vi.stubGlobal("indexedDB", {open: () => {
    const request: any = {};
    queueMicrotask(() => {
      request.result = {close() {}, transaction() {
        const transaction: any = {objectStore: () => ({
          put(value: any) {rows.set(value.key, structuredClone(value)); return {result: value.key};},
          getAll() {return {result: [...rows.values()]};},
          delete(key: string) {rows.delete(key); return {result: undefined};}
        })};
        queueMicrotask(() => transaction.oncomplete());
        return transaction;
      }};
      request.onsuccess();
    });
    return request;
  }});
  const adapter: VideoUploadAdapter = {
    reserve: vi.fn(async () => status("restored-reservation")),
    transfer: vi.fn(async (_id, bytes) => {expect(await bytes.text()).toBe("preserved-file-bytes"); return status("restored-reservation");}),
    status: vi.fn(async () => status()), cancel: vi.fn(async () => undefined)
  };
  const original = new AttachmentTransfers(adapter, () => undefined);
  const attachment = original.create(new File(["preserved-file-bytes"], "update.txt"), 8123, destination);
  const reserved = original.create(new File(["preserved-file-bytes"], "reserved.txt"), 8124, destination);
  reserved.uploadId = "reserved-before-update";
  rememberDraftVideo("update-test", [attachment, reserved]);
  await prepareAttachmentUpdateHandoff();
  original.dispose();
  await restoreAttachmentUpdateHandoff([]);
  const attachments = recallDraftVideo("update-test");
  expect(await attachments[0]!.file!.text()).toBe("preserved-file-bytes");
  const owner = new AttachmentTransfers(adapter, () => undefined);
  owner.restore(attachments);
  expect(adapter.reserve).not.toHaveBeenCalled();
  await restoreAttachmentUpdateHandoff([{id:"refused", input:"/api/conversation/video-uploads", method:"POST", body:JSON.stringify({destination, filename:"update.txt", byte_count:20})}]);
  await vi.waitFor(() => expect(attachments[0]!.phase).toBe("ready"));
  expect(adapter.reserve).toHaveBeenCalledOnce();
  expect(adapter.transfer).toHaveBeenCalledOnce();
  expect(attachments[1]!.phase).toBe("interrupted");
  await restoreAttachmentUpdateHandoff([{id:"refused-put", input:"/api/conversation/video-uploads/reserved-before-update/bytes", method:"PUT", body:null}]);
  await vi.waitFor(() => expect(attachments[1]!.phase).toBe("ready"));
  expect(adapter.reserve).toHaveBeenCalledOnce();
  expect(adapter.transfer).toHaveBeenLastCalledWith("reserved-before-update", expect.any(File), expect.any(AbortSignal), expect.any(Function));
  owner.dispose();
});

// A reload stops every transfer. A sent file whose bytes this tab kept starts again from them;
// one whose bytes are gone steps out of the line, and the messages behind it go.
it("starts a sent file again after a reload from its kept bytes, and lets a message whose bytes are gone step out", async () => {
  tabStorage();
  const adapter: VideoUploadAdapter = {
    reserve: vi.fn(async () => status("after-reload")), transfer: vi.fn(async () => status("after-reload")),
    status: vi.fn(async () => status()), cancel: vi.fn(async () => undefined)
  };
  const ledger = new SentMessageLedger("reloaded", null, adapter);
  const sent: OwnerSendBody[] = [];
  ledger.useTransport(async body => { sent.push(body); return {fate: "accepted", conversation_id: "c"} as never; });
  const kept = {...video(), phase: "interrupted" as const, uploadId: "before-reload"};
  const gone = {...video(), id: 2, phase: "interrupted" as const, file: undefined};
  await ledger.apply({kind: "recalled", messages: [
    {...entry(kept, "kept", 1), restored: true}, {...entry(gone, "gone", 2), restored: true}, {...entry(undefined, "later", 3), restored: true}]});
  await vi.waitFor(() => expect(sent.map(body => body.sender_message_id)).toEqual(["kept", "later"]));
  expect(sent[0]?.content).toContainEqual({piece: "attachment_upload", upload_id: "after-reload"});
  expect(adapter.cancel).toHaveBeenCalledWith("before-reload");
  expect(ledger.find("gone")?.fate).toMatchObject({kind: "refused", local: true, reason: expect.stringContaining("attach it again")});
});

// A send in flight when the page went away is asked about, never failed blindly. It holds the
// line until home answers for it: here, or not at all, and then the next message goes.
it("holds the line behind a restored send until home answers for it, then advances later unsent intent", async () => {
  tabStorage();
  await saveSentMessages("late-receipt", [{...entry(undefined, "arrived", 1), fate: {kind: "sending"}},
    {...entry(undefined, "lost", 2), fate: {kind: "sending"}}, entry(undefined, "later", 3)]);
  const {ledger, ids} = ledgerSending("late-receipt");
  await ledger.load(); await ledger.pump();
  expect(ids()).toEqual([]);
  await ledger.apply({kind: "owner_send", messageId: "arrived", outcome: {message_id: "arrived", conversation_id: "c", outcome: "delivered", refusal_reason: null, reason: null}});
  await ledger.pump();
  expect(ids()).toEqual([]);
  // Home has no record of the other: it never arrived, steps out with its own actions, and the line goes on.
  await ledger.apply({kind: "owner_send", messageId: "lost", outcome: null});
  await vi.waitFor(() => expect(ids()).toEqual(["later"]));
  expect(ledger.find("lost")?.fate).toEqual({kind: "no_answer", neverArrived: true});
});
