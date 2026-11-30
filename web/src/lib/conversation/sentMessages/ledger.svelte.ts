/** The sent-message ledger: the one owner of every message this browser sends.
 *
 * There is one ledger per destination (the Chief, a Manager, a Ticket), shared by the
 * conversation pane, its composer and Review. Every input goes through `apply`, which runs
 * the one reducer in fate.ts. The ledger saves itself after each change, sends waiting
 * messages in order, asks home about messages without an answer, and gives up on a request
 * that never answers. Screens only read `messages`. */
import { ownerSendPath, postOwnerSend, readOwnerSend, type SendOwner } from "../ownerSend";
import { theMachineIsOfflineRefusal, theServerRefusedTheSend } from "../outgoing";
import { uploadPiece } from "../videoUploads/pieces";
import { wasRefusedAttachmentResumed } from "../videoUploads/updateHandoff";
import type { DeliveredMessage, OwnerSendBody } from "../wire";
import { importLegacySentMessages } from "./legacy";
import { holdsComposerLine, nextSendDeadline, reduceSentMessages, type SentMessage, type SentMessageFate, type SentMessageInput,
  type SentMessageState } from "./fate";
import { recallSentMessages, releaseBytes, reserveBytes, saveSentMessages } from "./store";

export type SentMessageTransport = (body: OwnerSendBody) => Promise<DeliveredMessage>;
type Answered = (message: SentMessage, answer: DeliveredMessage) => void;
type FateMoved = (message: SentMessage, before: SentMessageFate["kind"]) => void;

const ledgers = new Map<string, SentMessageLedger>();

export function sentMessageLedgerKey(owner: SendOwner): string {
  return owner.kind === "chief" ? "owner:chief" : `owner:${owner.kind}:${owner.id}`;
}

/** The ledger for one destination. Every screen that sends there gets the same one. */
export function sentMessageLedger(key: string, owner: SendOwner | null = null): SentMessageLedger {
  let ledger = ledgers.get(key);
  if (!ledger) { ledger = new SentMessageLedger(key, owner); ledgers.set(key, ledger); }
  return ledger;
}

export function sentMessageLedgerFor(owner: SendOwner): SentMessageLedger {
  return sentMessageLedger(sentMessageLedgerKey(owner), owner);
}

/** The words for a limit a message passes. */
export const BYTE_LIMIT_NOTES = {
  images: "Wait for an outstanding image message to reach the conversation.",
  files: "Wait for an outstanding file message to reach the conversation."
} as const;
export const NOT_SAVED_NOTE = "The file could not be saved in this browser. It was returned to the composer.";

export class SentMessageLedger {
  readonly key: string;
  readonly owner: SendOwner | null;
  messages = $state.raw<readonly SentMessage[]>([]);
  /** Whether what this tab saved before has been read back. */
  ready = $state(false);
  #state: SentMessageState = { messages: [], settledIds: [] };
  #loading: Promise<void> | null = null;
  #transports: SentMessageTransport[] = [];
  #answered = new Set<Answered>();
  #fateMoved = new Set<FateMoved>();
  #checking = new Set<string>();
  #posting = new Set<string>();
  #pumping = false;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #handoff = new Set<string>();
  /** Messages being added whose saved copy is not confirmed yet. Nothing sends them. */
  #saving = new Set<string>();

  constructor(key: string, owner: SendOwner | null) {
    this.key = key;
    this.owner = owner;
    if (owner) this.#transports.push(body => postOwnerSend(ownerSendPath(owner), body));
  }

  /** Read back what this tab saved, once. Later callers wait for the same read. */
  load(): Promise<void> {
    this.#loading ??= (async () => {
      const saved = await recallSentMessages(this.key);
      this.apply({ kind: "recalled", messages: saved }, false);
      this.ready = true;
    })();
    return this.#loading;
  }

  /** Bring in what the build before the ledger saved under its old keys. */
  async importLegacy(sources: Parameters<typeof importLegacySentMessages>[0]): Promise<void> {
    await this.load();
    const { messages, forget } = await importLegacySentMessages(sources);
    if (messages.length === 0) { forget(); return; }
    for (const message of messages) reserveBytes(message);
    if (await this.apply({ kind: "recalled", messages })) forget();
  }

  /** Feed one input. Hands back whether the saved copy holds the result. */
  apply(input: SentMessageInput, save = true): Promise<boolean> {
    return this.#apply(input, save, true);
  }

  #apply(input: SentMessageInput, save: boolean, pump: boolean): Promise<boolean> {
    const next = reduceSentMessages(this.#state, input);
    if (next === this.#state) return Promise.resolve(true);
    const kept = new Set(next.messages.map(message => message.messageId));
    for (const message of this.#state.messages) if (!kept.has(message.messageId)) releaseBytes(message.messageId);
    const before = new Map(this.#state.messages.map(message => [message.messageId, message.fate.kind]));
    this.#state = next;
    this.messages = next.messages;
    for (const message of next.messages) {
      const was = before.get(message.messageId);
      if (was !== undefined && was !== message.fate.kind) for (const listener of this.#fateMoved) listener(message, was);
    }
    this.#scheduleDeadline();
    const saved = save ? this.save() : Promise.resolve(true);
    if (pump) void saved.then(() => this.pump());
    return saved;
  }

  save(): Promise<boolean> {
    return saveSentMessages(this.key, this.#state.messages.filter(message => !message.fromServer && message.fate.kind !== "delivered"));
  }

  find(messageId: string): SentMessage | undefined {
    return this.#state.messages.find(message => message.messageId === messageId);
  }

  /** Take a new message, saved before it goes. Hands back why it could not be taken, or null. */
  async add(message: SentMessage, { pump = true } = {}): Promise<string | null> {
    // A loaded ledger draws the message in the same task as the send, before the screen moves.
    if (!this.ready) await this.load();
    const limit = reserveBytes(message);
    if (limit) return BYTE_LIMIT_NOTES[limit];
    // A message goes only once its saved copy holds, so a refused save never sends it.
    this.#saving.add(message.messageId);
    try {
      if (!await this.#apply({ kind: "add", message }, true, false)) {
        await this.#apply({ kind: "remove", messageId: message.messageId }, false, false);
        return NOT_SAVED_NOTE;
      }
    } finally {
      this.#saving.delete(message.messageId);
    }
    if (pump) void this.pump();
    return null;
  }

  /** The way out for messages this ledger sends by itself. The newest screen's way is used. */
  useTransport(transport: SentMessageTransport): () => void {
    this.#transports.push(transport);
    void this.pump();
    return () => { this.#transports = this.#transports.filter(candidate => candidate !== transport); };
  }

  /** Hear each message whose fate moves, with the fate it had. A message just added has none. */
  onFateMoved(listener: FateMoved): () => void {
    this.#fateMoved.add(listener);
    return () => this.#fateMoved.delete(listener);
  }

  onAnswered(listener: Answered): () => void {
    this.#answered.add(listener);
    return () => this.#answered.delete(listener);
  }

  /** Send one message now, and hand back its fate once home answered or did not. */
  async post(messageId: string, transport = this.#transports.at(-1)): Promise<SentMessageFate | null> {
    const message = this.find(messageId);
    if (!message?.request || !transport || this.#posting.has(messageId) || this.#saving.has(messageId)) return message?.fate ?? null;
    this.#posting.add(messageId);
    const body: OwnerSendBody = {
      ...message.request,
      content: [...message.content.filter(piece => piece.piece !== "video_upload" && piece.piece !== "attachment_upload") as OwnerSendBody["content"],
        ...(message.uploads ?? []).filter(upload => upload.phase === "ready" && upload.uploadId).map(uploadPiece)]
    };
    await this.apply({ kind: "posting", messageId, now: Date.now() });
    if (this.find(messageId)?.fate.kind !== "sending") {
      // It left, or something settled it, while its sending was being saved.
      this.#posting.delete(messageId);
      return this.find(messageId)?.fate ?? null;
    }
    try {
      const answer = await transport(body);
      await this.apply({ kind: "answer", messageId, answer });
      const answered = this.find(messageId) ?? message;
      for (const listener of this.#answered) listener(answered, answer);
    } catch (error) {
      if (theServerRefusedTheSend(error)) {
        const offline = theMachineIsOfflineRefusal(error);
        await this.apply({ kind: "refused", messageId, reason: offline?.reason ?? (error as Error).message,
          ...(offline ? { detail: offline.detail, machineOffline: true } : {}) });
      } else {
        // No answer came back, so the message may or may not be there. Home is asked.
        await this.apply({ kind: "no_answer", messageId });
        void this.check([messageId]);
      }
    } finally {
      this.#posting.delete(messageId);
    }
    return this.find(messageId)?.fate ?? null;
  }

  /** Send waiting messages in the order they were made. Each Review composer and the
   *  conversation composer keep their own line, so a message held for the person in one
   *  line does not stop another. Files must finish first. */
  async pump(): Promise<void> {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      for (;;) {
        const lanes = new Map<string, SentMessage>();
        for (const message of [...this.#state.messages].sort((one, other) => one.sentAtUnixMilliseconds - other.sentAtUnixMilliseconds)) {
          const inLine = message.sentFrom
            ? message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local)
            : holdsComposerLine(message);
          if (!inLine || message.fromServer || this.#saving.has(message.messageId)) continue;
          const lane = message.sentFrom ?? "composer";
          if (!lanes.has(lane)) lanes.set(lane, message);
        }
        const ready = [...lanes.values()].find(message => {
          if (message.fate.kind !== "waiting" || message.fate.paused) return false;
          // An upload the app update resumes finishes by itself; any other stopped upload failed.
          const failed = message.uploads?.find(upload => upload.phase === "failed"
            || (upload.phase === "interrupted" && !wasRefusedAttachmentResumed(upload)));
          if (failed) {
            void this.apply({ kind: "refused", messageId: message.messageId, reason: failed.error ?? "An attachment could not be uploaded.", local: true });
            return false;
          }
          return (message.uploads ?? []).every(upload => upload.phase === "ready" && upload.uploadId);
        });
        if (!ready || this.#transports.length === 0) return;
        const fate = await this.post(ready.messageId);
        if (fate?.kind === "waiting") return;
      }
    } finally {
      this.#pumping = false;
    }
  }

  /** Upload handles moved. Their messages are saved and sent if they can go. Plain handles
   *  are not reactive, so their messages are drawn again unless the caller's handles are. */
  touch(redraw = true): void {
    if (redraw && this.#state.messages.some(message => message.uploads?.length)) {
      this.#state = { ...this.#state, messages: this.#state.messages.map(message => message.uploads?.length ? { ...message } : message) };
      this.messages = this.#state.messages;
    }
    void this.save();
    void this.pump();
  }

  /** Ask home what became of messages that have no settled answer. */
  async check(ids?: readonly string[]): Promise<void> {
    const owner = this.owner;
    if (!owner) return;
    await this.load();
    const asking = this.#state.messages.filter(message => !message.fromServer && message.request
      && !this.#checking.has(message.messageId) && !this.#posting.has(message.messageId)
      && (ids ? ids.includes(message.messageId) : ["checking", "no_answer", "accepted", "held"].includes(message.fate.kind)));
    await Promise.all(asking.map(async message => {
      this.#checking.add(message.messageId);
      try {
        const outcome = await readOwnerSend(owner, message.messageId);
        // A request that went out again while home was asked answers for itself.
        if (!this.#posting.has(message.messageId)) await this.apply({ kind: "owner_send", messageId: message.messageId, outcome });
      } catch {
        // Unreachable: the next connection or a retry asks again.
      } finally {
        this.#checking.delete(message.messageId);
      }
    }));
  }

  /** Messages in one conversation that no row has answered for yet. */
  receiptCandidates(conversationId: string): string[] {
    return this.#state.messages.filter(message => !message.fromServer && message.conversationId === conversationId
      && ["sending", "checking", "no_answer", "accepted", "held"].includes(message.fate.kind)).map(message => message.messageId);
  }

  /** An app update is about to replace the page: a message that has not gone may go by
   *  itself after the reload. */
  async prepareUpdateHandoff(): Promise<void> {
    const saves: Promise<boolean>[] = [];
    for (const message of this.#state.messages) {
      if (message.fate.kind !== "waiting" || message.fate.paused || message.resumeAfterUpdate) continue;
      this.#handoff.add(message.messageId);
      saves.push(this.apply({ kind: "update", messageId: message.messageId, changes: { resumeAfterUpdate: true } }));
    }
    await Promise.all(saves);
  }

  cancelUpdateHandoff(): void {
    for (const messageId of this.#handoff) void this.apply({ kind: "update", messageId, changes: { resumeAfterUpdate: undefined } });
    this.#handoff.clear();
  }

  #scheduleDeadline(): void {
    clearTimeout(this.#deadline);
    const at = nextSendDeadline(this.#state.messages);
    if (at === null) return;
    this.#deadline = setTimeout(() => void this.apply({ kind: "deadline", now: Math.max(Date.now(), at) }), Math.max(0, at - Date.now()));
  }

}

export async function prepareSentMessagesUpdateHandoff(): Promise<void> { await Promise.all([...ledgers.values()].map(ledger => ledger.prepareUpdateHandoff())); }
export function cancelSentMessagesUpdateHandoff(): void { for (const ledger of ledgers.values()) ledger.cancelUpdateHandoff(); }
