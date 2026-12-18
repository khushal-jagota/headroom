/** What happened to a message this browser sent: one fate, moved by one reducer.
 *
 * The server takes a message in two steps. It accepts it (home holds it), and it settles it
 * later: delivered, refused, uncertain or discarded. A message that waits for a busy agent is
 * held between the two. The fate follows those steps. Four values are this browser's own:
 * a send still in this tab (`waiting`), a request with no answer yet (`sending`), a message
 * whose answer is being asked for again (`checking`), and one that never got an answer
 * (`no_answer`). A discarded message leaves the ledger, and its row says what happened.
 */
import { messageContentOf, type HeldPrompt, type MessagePiece, type OwnerSendBody, type OwnerSendOutcome,
  type PendingMessage, type PromptDeliveryFate, type PromptDeliveryMode, type PromptQueueReason,
  type SentMessagePiece } from "../wire";
import type { PendingAttachment } from "../videoUploads/contracts";
import type { ConversationLens } from "../lens";
import type { ComposerSendAttempt } from "../../../components/conversation/composer/draftTransaction";
import { fateSentence, type RunSelection } from "../composer";
import { queuedMessageLabel } from "../heldPrompts";
import { SEND_DEADLINE_MILLISECONDS } from "../outgoing";

export type SentMessageFate =
  /** Saved in this tab. Files still upload, or an earlier send goes first. `paused` says why
   *  it will not go by itself until the person acts. */
  | { kind: "waiting"; paused?: string }
  | { kind: "sending" }
  | { kind: "checking" }
  /** No answer came. `neverArrived`: home was asked since, and has no record of it. */
  | { kind: "no_answer"; neverArrived?: true }
  | { kind: "accepted" }
  /** Home holds it for a busy agent. A held prompt id comes from the server's queue. */
  | { kind: "held"; heldPromptId: string | null; position: number; count: number; queueReason: PromptQueueReason | null }
  | { kind: "delivered" }
  /** Not sent. `local` is a refusal this browser made, such as a failed upload. */
  | { kind: "refused"; reason: string; detail?: string; machineOffline?: boolean; local?: boolean }
  | { kind: "uncertain"; heldPromptId?: string };

export type SentMessage = {
  messageId: string;
  /** The mounted bubble keeps this identity when its words are sent again. */
  displayMessageId?: string;
  /** Not sent from this page's composer: brought back after a reload, sent from Review, or
   *  another sender's message the server holds. Such a message does not ask for send placement. */
  restored: boolean;
  /** Another sender's message, known only from the server's held or pending lists. */
  fromServer?: boolean;
  /** The lenses that show another sender's message. Own messages always show. */
  shownInLenses?: readonly ConversationLens[];
  /** The Review composer that sent it, by its draft key. */
  sentFrom?: string;
  /** The conversation it was sent to, or settled in. Null before one exists. */
  conversationId: string | null;
  /** The request as it goes out, without its content. Absent for another sender's message. */
  request?: Omit<OwnerSendBody, "content">;
  content: readonly (MessagePiece | SentMessagePiece)[];
  senderLabel: string;
  mode: PromptDeliveryMode;
  sentAtUnixMilliseconds: number;
  attachmentNames?: readonly string[];
  /** A Queue send made while a turn ran. It waits in the tray until the server places it. */
  queueWhilePending?: boolean;
  /** What the person picked, whole, so that a send again from the thread runs on it. */
  runSelection?: RunSelection;
  /** Files still on their way. Their upload pieces join the content when it goes. */
  uploads?: PendingAttachment[];
  /** The composer state the send came from, so Edit can put it back. */
  composerAttempt?: ComposerSendAttempt;
  /** When its request last went out. The wait for an answer counts from here. */
  postedAtUnixMilliseconds?: number;
  fate: SentMessageFate;
};

import { AGENT_DID_NOT_CONFIRM, isMessageOutcomeRowKind, MESSAGE_OUTCOME_ROW_KINDS, type MessageOutcomeRowKind } from "../messageOutcome";
export { AGENT_DID_NOT_CONFIRM, isMessageOutcomeRowKind, MESSAGE_OUTCOME_ROW_KINDS, type MessageOutcomeRowKind };

export const NOT_DELIVERED = "The message did not reach the agent.";

/** The note under a message for each fate. Null says nothing: arriving is the normal case. */
export function sentMessageNote(message: SentMessage): string | null {
  switch (message.fate.kind) {
    case "waiting": return message.fate.paused ?? null;
    case "sending": return message.request ? "Sending…" : null;
    case "checking": return null;
    case "no_answer": return "No response from Panels";
    case "accepted": return "Accepted for delivery";
    case "held": return "Queued";
    case "delivered": return null;
    case "refused": return message.fate.reason;
    case "uncertain": return AGENT_DID_NOT_CONFIRM;
  }
}

/** A send the server has not answered yet, and that nothing has yet shown to have failed. */
export function isSending(message: SentMessage): boolean {
  return message.fate.kind === "sending" && message.request !== undefined;
}

/** Home has this send: it accepted it, or the agent has it. The pane places such a send as a
 *  send, not as a message brought back to recover. */
export function homeHasTheSend(message: SentMessage): boolean {
  return message.fate.kind === "accepted" || message.fate.kind === "delivered";
}

/** A Queue send behind a running turn waits in the tray: held by the server, or on its way
 *  and not placed yet. Everything else is drawn in the thread. */
export function belongsInQueueTray(message: SentMessage): boolean {
  if (message.mode !== "queue") return false;
  if (message.fate.kind === "held") return true;
  return message.queueWhilePending === true
    && (message.fate.kind === "waiting" || message.fate.kind === "sending" || message.fate.kind === "accepted");
}

export function queuePosition(message: SentMessage): number {
  return message.fate.kind === "held" && message.fate.position > 0 ? message.fate.position : Number.MAX_SAFE_INTEGER;
}

/** A send still in the destination's one line, from any screen: not gone yet, or gone without an
 *  answer and not yet known to home. A later send waits behind it, so none overtakes another.
 *  A message that failed for good, or that waits for the person, has stepped out of the line. */
export function holdsTheLine(message: SentMessage): boolean {
  if (message.fromServer || !message.request) return false;
  const fate = message.fate;
  return (fate.kind === "waiting" && !fate.paused) || fate.kind === "checking" || (fate.kind === "no_answer" && !fate.neverArrived);
}

/** A message the record will answer for, so a conversation holding one reads the record again. */
export function isWaitingOnTheRecord(message: SentMessage): boolean {
  return ["checking", "no_answer", "accepted", "held"].includes(message.fate.kind);
}

/** Its words, ready for the person to edit, when it holds only words. */
export function editableWords(message: SentMessage): string | null {
  return message.content.every(piece => piece.piece === "text")
    ? message.content.map(piece => piece.piece === "text" ? piece.text : "").join("").trim() || null : null;
}

const STEP: Record<SentMessageFate["kind"], number> = {
  waiting: 0, sending: 1, checking: 1, no_answer: 1, accepted: 2, held: 3, delivered: 4, refused: 4, uncertain: 4
};
function settled(fate: SentMessageFate): boolean { return STEP[fate.kind] === 4; }

/** What one answer from the server says, as a fate. Null: the message left on purpose. */
export function fateOfAnswer(answer: PromptDeliveryFate, laterRead = false): SentMessageFate | null {
  switch (answer.fate) {
    case "accepted": return { kind: "accepted" };
    case "queued": return { kind: "held", heldPromptId: null, position: answer.queue_position, count: 0, queueReason: null };
    case "started":
    case "injected": return { kind: "delivered" };
    case "uncertain": return { kind: "uncertain" };
    // A suppression the send itself answered is a refusal. One read later is a message home
    // accepted and then dropped on purpose, and its row says so.
    case "suppressed": if (laterRead) return null;
    // falls through
    case "refused": return { kind: "refused", reason: fateSentence(answer) ?? NOT_DELIVERED };
  }
}

/** A later read of one owner message, as a fate. Null: home dropped it on purpose. */
export function fateOfOwnerSend(outcome: OwnerSendOutcome): SentMessageFate | null {
  switch (outcome.outcome) {
    case "pending": return { kind: "accepted" };
    case "delivered": return { kind: "delivered" };
    case "uncertain": return { kind: "uncertain" };
    case "discarded": return null;
    case "refused": return fateOfAnswer({ fate: "refused", refusal_reason: outcome.refusal_reason as never, reason: outcome.reason });
  }
}

function fateOfReceipt(kind: MessageOutcomeRowKind): SentMessageFate | null {
  if (kind === "prompt") return { kind: "delivered" };
  if (kind === "prompt_uncertain") return { kind: "uncertain" };
  if (kind === "prompt_refused") return { kind: "refused", reason: NOT_DELIVERED };
  return null;
}


export type SentMessageInput =
  | { kind: "add"; message: SentMessage }
  | { kind: "recalled"; messages: readonly SentMessage[] }
  | { kind: "posting"; messageId: string; now: number }
  | { kind: "answer"; messageId: string; answer: PromptDeliveryFate & { conversation_id: string | null }; laterRead?: boolean }
  | { kind: "no_answer"; messageId: string }
  | { kind: "refused"; messageId: string; reason: string; detail?: string; machineOffline?: boolean; local?: boolean }
  | { kind: "owner_send"; messageId: string; outcome: OwnerSendOutcome | null }
  | { kind: "receipts"; receipts: readonly { sender_message_id: string; fate: MessageOutcomeRowKind }[] }
  /** The rows drawn for one conversation. A message whose row is drawn leaves; without a
   *  transcript, a delivered message has nothing left to show. */
  | { kind: "rows"; conversationId: string; drawn: ReadonlySet<string>; transcript: boolean }
  | { kind: "view"; conversationId: string; held: readonly HeldPrompt[]; pending: readonly PendingMessage[]; shownInLenses: (prompt: HeldPrompt | PendingMessage) => readonly ConversationLens[] }
  /** The record of this conversation was read: what is still being checked never arrived. */
  | { kind: "record_read"; conversationId: string | null }
  | { kind: "deadline"; now: number }
  | { kind: "retry"; messageId: string }
  | { kind: "update"; messageId: string; changes: Pick<SentMessage, "uploads">; fate?: SentMessageFate }
  | { kind: "remove"; messageId: string };

export type SentMessageState = {
  messages: readonly SentMessage[];
  /** Ids whose record rows were drawn, so a late server list does not bring them back. */
  settledIds: readonly string[];
};

const SETTLED_LIMIT = 300;
const DELIVERED_LIMIT = 300;

/** The one place a sent message's fate moves. Pure: it hands back the next state, or the
 *  same state when nothing changed. */
export function reduceSentMessages(state: SentMessageState, input: SentMessageInput): SentMessageState {
  const { messages } = state;
  const at = (id: string) => messages.findIndex(message => message.messageId === id);
  const replace = (id: string, next: (message: SentMessage) => SentMessage | null): SentMessageState => {
    const index = at(id);
    if (index < 0) return state;
    const current = messages[index]!;
    const changed = next(current);
    if (changed === current) return state;
    const list = [...messages];
    if (changed === null) list.splice(index, 1); else list[index] = changed;
    return { ...state, messages: list };
  };
  const moveTo = (message: SentMessage, fate: SentMessageFate | null, conversationId?: string | null): SentMessage | null => {
    if (fate === null) return null;
    const place = conversationId && conversationId !== message.conversationId ? { conversationId } : {};
    // An answer never moves a message back a step, and a settled message stays settled.
    const holds = settled(message.fate) ? fate.kind !== message.fate.kind : STEP[fate.kind] < STEP[message.fate.kind];
    if (holds) return "conversationId" in place ? { ...message, ...place } : message;
    if (fate.kind === "held" && message.fate.kind === "held" && fate.heldPromptId === null) {
      fate = { ...message.fate, position: fate.position || message.fate.position };
    }
    return { ...message, ...place, fate };
  };

  switch (input.kind) {
    case "add": {
      const list = messages.filter(message => message.messageId !== input.message.messageId);
      return { ...state, messages: [...list, input.message] };
    }
    case "recalled": {
      // A server list read before the recall drew this tab's own message as another sender's.
      // The own copy takes its place, at the further step of the two.
      const recalledById = new Map(input.messages.map(message => [message.messageId, message]));
      let changed = false;
      const list = messages.map(message => {
        const own = message.fromServer ? recalledById.get(message.messageId) : undefined;
        if (!own) return message;
        changed = true;
        return { ...own, conversationId: message.conversationId ?? own.conversationId,
          fate: STEP[message.fate.kind] >= STEP[own.fate.kind] ? message.fate : own.fate };
      });
      const known = new Set(list.map(message => message.messageId));
      const added = input.messages.filter(message => !known.has(message.messageId) && !state.settledIds.includes(message.messageId));
      return added.length || changed ? { ...state, messages: [...list, ...added] } : state;
    }
    case "posting":
      return replace(input.messageId, message => ({ ...message, fate: { kind: "sending" }, postedAtUnixMilliseconds: input.now }));
    case "answer":
      return replace(input.messageId, message => moveTo(message, fateOfAnswer(input.answer, input.laterRead), input.answer.conversation_id));
    case "no_answer":
      return replace(input.messageId, message => STEP[message.fate.kind] <= 1 ? { ...message, fate: { kind: "no_answer" } } : message);
    case "refused":
      return replace(input.messageId, message => STEP[message.fate.kind] <= 1 ? {
        ...message, fate: { kind: "refused", reason: input.reason, ...(input.detail ? { detail: input.detail } : {}),
          ...(input.machineOffline ? { machineOffline: true } : {}), ...(input.local ? { local: true } : {}) }
      } : message);
    case "owner_send":
      return replace(input.messageId, message => {
        // Home has no record: a message being checked never arrived. A request still on its
        // way may yet arrive, so it is left to its own answer.
        if (input.outcome === null) return message.fate.kind === "checking" || (message.fate.kind === "no_answer" && !message.fate.neverArrived)
          ? { ...message, fate: { kind: "no_answer", neverArrived: true } } : message;
        return moveTo(message, fateOfOwnerSend(input.outcome), input.outcome.conversation_id);
      });
    case "receipts": {
      let next = state;
      for (const receipt of input.receipts) {
        const index = next.messages.findIndex(message => message.messageId === receipt.sender_message_id);
        if (index < 0) continue;
        const message = next.messages[index]!;
        const moved = moveTo(message, fateOfReceipt(receipt.fate));
        if (moved === message) continue;
        const list = [...next.messages];
        if (moved === null) list.splice(index, 1); else list[index] = moved;
        next = { ...next, messages: list };
      }
      return next;
    }
    case "rows": {
      const drawn = input.drawn;
      const leaving = (message: SentMessage) => message.conversationId === input.conversationId
        && (drawn.has(message.messageId) || (!input.transcript && message.fate.kind === "delivered"));
      let list = messages.filter(message => !leaving(message));
      const delivered = list.filter(message => message.fate.kind === "delivered");
      if (delivered.length > DELIVERED_LIMIT) {
        const dropped = new Set(delivered.slice(0, delivered.length - DELIVERED_LIMIT).map(message => message.messageId));
        list = list.filter(message => !dropped.has(message.messageId));
      }
      const newlySettled = [...drawn].filter(id => !state.settledIds.includes(id));
      if (list.length === messages.length && newlySettled.length === 0) return state;
      return { messages: list.length === messages.length ? messages : list,
        settledIds: newlySettled.length ? [...state.settledIds, ...newlySettled].slice(-SETTLED_LIMIT) : state.settledIds };
    }
    case "view": {
      const settledIds = new Set(state.settledIds);
      const queued = input.held.filter(held => !held.delivery_uncertain);
      const listed = new Set<string>();
      let list = messages.filter(message => !(message.fromServer && message.conversationId === input.conversationId));
      const own = (id: string) => list.findIndex(message => message.messageId === id && !message.fromServer);
      const place = (id: string, fate: SentMessageFate, server: () => SentMessage) => {
        listed.add(id);
        if (settledIds.has(id)) return;
        const index = own(id);
        if (index < 0) { list.push(server()); return; }
        const message = list[index]!;
        if (settled(message.fate) || (STEP[fate.kind] < STEP[message.fate.kind] && message.fate.kind !== "held")) return;
        list[index] = { ...message, fate, conversationId: input.conversationId };
      };
      for (const held of input.held) {
        const id = held.sender_message_id ?? `held:${held.held_prompt_id}`;
        const fate: SentMessageFate = held.delivery_uncertain
          ? { kind: "uncertain", heldPromptId: held.held_prompt_id }
          : { kind: "held", heldPromptId: held.held_prompt_id, position: queued.indexOf(held) + 1, count: queued.length, queueReason: held.queue_reason };
        place(id, fate, () => ({
          messageId: id, restored: true, fromServer: true, shownInLenses: input.shownInLenses(held),
          conversationId: input.conversationId, content: messageContentOf(held), senderLabel: held.sender_label,
          mode: held.requested_mode ?? "queue", sentAtUnixMilliseconds: held.sent_at_unix_milliseconds, fate
        }));
      }
      // A message without its own instant keeps the server's order, after everything before it.
      let latest = Math.max(0, ...list.map(message => message.sentAtUnixMilliseconds));
      for (const pending of input.pending) {
        latest = Math.max(latest, pending.sent_at_unix_milliseconds ?? latest);
        const sentAt = pending.sent_at_unix_milliseconds ?? latest;
        place(pending.sender_message_id, { kind: "accepted" }, () => {
          const pieces = messageContentOf(pending);
          const attached = pieces.filter((piece): piece is Exclude<MessagePiece, { piece: "text" }> => piece.piece !== "text");
          return {
            messageId: pending.sender_message_id, restored: true, fromServer: true, shownInLenses: input.shownInLenses(pending),
            conversationId: input.conversationId,
            // Its files stay at home until delivery. The bubble names them, as a send on its way does.
            content: pieces.filter(piece => piece.piece === "text"),
            ...(attached.length ? { attachmentNames: attached.map(piece => piece.file_name ?? queuedMessageLabel([piece])) } : {}),
            senderLabel: pending.sender_label, mode: pending.requested_mode, sentAtUnixMilliseconds: sentAt,
            fate: { kind: "accepted" }
          };
        });
      }
      // An own message the server no longer queues is still home's until its row says more.
      list = list.map(message => !message.fromServer && message.conversationId === input.conversationId
        && message.fate.kind === "held" && !listed.has(message.messageId) && message.fate.heldPromptId !== null
        ? { ...message, fate: { kind: "accepted" } } : message);
      // A read that says nothing new leaves the ledger as it was, so nothing redraws.
      const before = new Map(messages.map(message => [message.messageId, message]));
      const same = (one: SentMessage, other: SentMessage | undefined) => other !== undefined && (one === other
        || JSON.stringify({ ...one, uploads: undefined, composerAttempt: undefined })
          === JSON.stringify({ ...other, uploads: undefined, composerAttempt: undefined }));
      if (list.length === messages.length && list.every(message => same(message, before.get(message.messageId)))) return state;
      return { ...state, messages: list };
    }
    case "record_read": {
      if (!messages.some(message => message.fate.kind === "checking" && message.conversationId === input.conversationId)) return state;
      return { ...state, messages: messages.map(message => message.fate.kind === "checking" && message.conversationId === input.conversationId
        ? { ...message, fate: { kind: "no_answer", neverArrived: true } } : message) };
    }
    case "deadline": {
      const late = (message: SentMessage) => message.fate.kind === "sending"
        && input.now - (message.postedAtUnixMilliseconds ?? message.sentAtUnixMilliseconds) >= SEND_DEADLINE_MILLISECONDS;
      if (!messages.some(late)) return state;
      return { ...state, messages: messages.map(message => late(message) ? { ...message, fate: { kind: "no_answer" } } : message) };
    }
    case "retry":
      return replace(input.messageId, message => (message.fate.kind === "refused" && message.fate.local) || message.fate.kind === "waiting"
        ? { ...message, fate: { kind: "waiting" } } : message);
    case "update":
      return replace(input.messageId, message => ({ ...message, ...input.changes, ...(input.fate ? { fate: input.fate } : {}) }));
    case "remove":
      return replace(input.messageId, () => null);
  }
}

/** When the earliest send still waiting for its answer runs out of time, or null. */
export function nextSendDeadline(messages: readonly SentMessage[]): number | null {
  const deadlines = messages.filter(message => message.fate.kind === "sending")
    .map(message => (message.postedAtUnixMilliseconds ?? message.sentAtUnixMilliseconds) + SEND_DEADLINE_MILLISECONDS);
  return deadlines.length ? Math.min(...deadlines) : null;
}
