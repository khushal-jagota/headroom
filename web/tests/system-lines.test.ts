import { afterEach, describe, expect, it, vi } from "vitest";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";
import { render } from "svelte/server";
import UserMessage from "../src/components/conversation/UserMessage.svelte";
import TurnAnchor from "../src/components/conversation/TurnAnchor.svelte";
import ConversationDockRow from "../src/components/conversation/ConversationDockRow.svelte";
import TranscriptStatusRow from "../src/components/conversation/TranscriptStatusRow.svelte";
import { turnEndingStatus, turnFailureSentence, type TranscriptRow } from "../src/lib/conversation/transcript";
import { SvelteSet } from "svelte/reactivity";
import ProjectedTranscript from "../src/components/conversation/view/ProjectedTranscript.svelte";
import type { ConversationViewItem, ConversationViewStatus } from "../src/lib/conversation/view/contracts";
import type { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";

// Every system and lifecycle line is the one SystemLine, no line is a card, and a message
// that was not delivered says so on one line under its bubble.

const read = vi.hoisted(() => ({ data: undefined as { title: string } | undefined, error: null as Error | null }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => read }));

type PromptRow = Extract<TranscriptRow, { kind: "prompt" | "prompt_refused" | "prompt_uncertain" | "prompt_discarded" }>;
const words = [{ piece: "text" as const, text: "Are you still on this?" }];
const base = { key: "e1", sequence: 1, createdAt: 1, content: words, senderLabel: "owner", senderMessageId: null };
const draw = (row: PromptRow, ownSenderLabel = "owner") => render(UserMessage, { props: { row, conversationId: "c", ownSenderLabel } }).body;
const rateLimited = "stream disconnected before completion: rate limit reached for gpt-6.1-sol (resets in 41m)";

describe("what a status says", () => {
  it("names a failed turn's cause in plain words and keeps the backend's own beneath", () => {
    expect(turnEndingStatus("failed", rateLimited)).toEqual({
      tone: "error",
      title: "The turn stopped because the model's rate limit was reached.",
      detail: rateLimited,
      next: "The provider said the limit resets in 41m. Send a message after that, or choose another model.",
      action: "choose-model",
      brief: "The model's rate limit was reached. It resets in 41m.",
      detailOpen: false
    });
    expect(turnFailureSentence("codex app-server exited with code 1")).toBe("The turn stopped because the agent's process exited.");
    expect(turnFailureSentence("something nobody has seen")).toBe("The turn stopped because of an error.");
    expect(turnEndingStatus("failed", "something nobody has seen")?.detailOpen).toBe(true);
    expect(turnEndingStatus("failed", "429 Too Many Requests")?.next).toBe("Send a message once the limit resets, or choose another model.");
  });

  it("says an interrupted turn and a turn with no ending the same way", () => {
    expect(turnEndingStatus("interrupted", null)).toEqual({ tone: "stopped", title: "Stopped before it finished", detail: null });
    // With its turn's length known, the stopped turn's one line says it (its head is not drawn).
    expect(turnEndingStatus("interrupted", null, 525)).toEqual({ tone: "stopped", title: "Stopped after 8m 45s", detail: null });
    expect(turnEndingStatus("completed", null)).toBeNull();
  });
});

describe("a turn's status line", () => {
  it("a failed turn is one line that opens onto the backend's words, with its next step under it", () => {
    const html = render(TranscriptStatusRow, { props: { status: turnEndingStatus("failed", rateLimited)!, role: "alert" } }).body;
    expect(html).toContain('data-conversation-status-tone="error"');
    expect(html).toMatch(/This turn failed<span aria-hidden="true">( · )<\/span><span data-conversation-status-next="">The model's rate limit was reached\. It resets in 41m<\/span>/);
    // The line itself is the disclosure: no separate Details button. Closed, the words wait.
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*data-conversation-status-details/);
    expect(html).not.toMatch(/>Details</);
    expect(html).not.toMatch(/<pre data-conversation-status-detail/);
    // The real next step stands under the line.
    expect(html.indexOf("data-conversation-status-choose-model")).toBeGreaterThan(html.indexOf("data-conversation-status-details"));
    expect(html).not.toMatch(/callout|cv-button/);
  });

  it("opens the backend's words at once when they are the only explanation", () => {
    const html = render(TranscriptStatusRow, { props: { status: turnEndingStatus("failed", "something nobody has seen")! } }).body;
    expect(html).toMatch(/aria-expanded="true"/);
    expect(html).toMatch(/<pre data-conversation-status-detail[^>]*>something nobody has seen<\/pre>/);
  });

  // The spinner follows the server's word that the turn runs, not the rhythm of live frames:
  // a quiet tool run sends none for far longer than the 2 s it used to be allowed.
  afterEach(() => vi.useRealTimers());
  it("a running turn with no update for 30 s still turns; a turn that is no longer running draws no spinner", () => {
    vi.useFakeTimers();
    const props = { onToggle: () => {}, opened: true, status: { kind: "working", clock: "2m 14s" } as const };
    const first = render(ConversationDockRow, { props }).body;
    vi.advanceTimersByTime(30_000);
    const quiet = render(ConversationDockRow, { props }).body;
    for (const html of [first, quiet]) {
      expect(html).toContain("is-turning");
      expect(html).not.toContain("data-conversation-alive-fresh");
    }
    expect(render(ConversationDockRow, { props: { ...props, status: { kind: "offline", clock: null } } }).body).not.toContain("is-turning");
    expect(render(TurnAnchor, { props: { durationSeconds: 30 } }).body).not.toContain("is-turning");
  });
});

describe("a message's system lines", () => {
  it("a message that was not delivered says so on one line under its bubble: the reason, then its menu", () => {
    const sentence = "codex app-server exited with code 1 before it accepted the prompt";
    const html = draw({ ...base, kind: "prompt_refused", reason: "backend_did_not_start", sentence });
    // The bubble wears no failure outline, and holds only the words.
    expect(html).not.toContain("is-failed");
    const bubble = html.slice(html.indexOf("data-conversation-bubble"), html.indexOf("message-status-window"));
    expect(bubble).not.toContain("c2-undelivered");
    const line = html.slice(html.indexOf('class="c2-undelivered'));
    expect(line).toContain('role="alert"');
    expect(line).toMatch(/Not delivered<span aria-hidden="true"> · <\/span>The agent did not start<\/span>/);
    // The backend's words are behind Copy error, not a Details disclosure.
    expect(html).not.toContain("data-conversation-status-details");
    expect(line).toContain('aria-haspopup="menu"');
    // No separate card, no "!" beside the bubble.
    expect(html).not.toMatch(/callout|has-callout/);
    expect(html).not.toContain("data-conversation-system-line");
  });

  it("a message the offline machine turned away offers one Try again, the rest in its menu", () => {
    const local: SentMessage = { messageId: "m1", restored: false, conversationId: "c", content: words, senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: 1,
      fate: { kind: "refused", reason: "The machine is offline", detail: "Waiting for Build host", machineOffline: true } };
    const html = render(UserMessage, { props: { local, conversationId: "c", ownSenderLabel: "owner", onSendAgain: () => undefined } }).body;
    expect(html).not.toContain("is-failed");
    expect(html).toMatch(/Not delivered<span aria-hidden="true"> · <\/span>The machine is offline/);
    expect(html).toMatch(/data-conversation-held-send-again="m1"[^>]*>Try again</);
    // Dismiss and the other actions wait in the closed menu.
    expect(html).not.toContain("data-conversation-held-stop-drawing");
    expect(html).toContain('title="Waiting for Build host"');
  });

  it("ordinary and steered messages have no status line", () => {
    expect(draw({ ...base, kind: "prompt", mode: "queue", sentAtUnixMilliseconds: 1000 })).not.toContain("data-conversation-system-line");
    expect(draw({ ...base, kind: "prompt", mode: "steer", sentAtUnixMilliseconds: 1000 })).not.toContain("data-conversation-system-line");
  });

  it("a message from Panels is one item, \"Panels system\" and the message", () => {
    const html = draw({ ...base, kind: "prompt", mode: "queue", sentAtUnixMilliseconds: 1000, senderLabel: "Panels" });
    expect(html).toContain('data-conversation-message-from="panels"');
    expect(html).toMatch(/cv-item-label[^>]*>Panels system<\/span>/);
    // The browser fills the Markdown host after mount.
    expect(html).toMatch(/data-conversation-note[^]*class="markdown-host/);
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("c2-bubble");
  });

  it("a message from another agent is \"Message received\" from its Ticket's title, or from Chief", () => {
    const fromTicket = { ...base, kind: "prompt" as const, mode: "queue" as const, sentAtUnixMilliseconds: 1000,
      senderLabel: 'Worker on "Fix the composer" (ticket t_1), under Chief', sender: { kind: "ticket", id: "t_1" } };
    read.data = undefined;
    // Until the Ticket is read, its title comes from the label Panels wrote.
    expect(draw(fromTicket)).toMatch(/Message received<\/span>[^]*data-conversation-item-preview[^>]*>from Fix the composer</);
    read.data = { title: "Keep the composer height steady" };
    expect(draw(fromTicket)).toMatch(/data-conversation-item-preview[^>]*>from Keep the composer height steady</);
    const fromChief = draw({ ...fromTicket, senderLabel: "Chief", sender: { kind: "chief", id: "chief" } });
    expect(fromChief).toMatch(/data-conversation-item-preview[^>]*>from Chief</);
    expect(fromChief).toMatch(/data-conversation-note[^]*class="markdown-host/);
    expect(fromChief).not.toContain("aria-expanded");
    expect(fromChief).not.toContain("c2-bubble");
    expect(fromChief).not.toContain("data-conversation-system-mark");
    // One that did not reach this agent is not "received": its own item says what became of it.
    const refused = draw({ ...fromTicket, kind: "prompt_refused" as const, reason: "backend_rejected_prompt" as const,
      sentence: "The agent was busy." });
    expect(refused).toMatch(/cv-item-label[^>]*>Message<\/span>/);
    expect(refused).toMatch(/data-conversation-item-ended[^>]*>Not delivered</);
    expect(refused).toContain("The agent was busy.");
    expect(refused).not.toContain("aria-expanded");
    expect(refused).not.toContain("Message received");
    expect(refused).not.toContain("data-conversation-message-status");
  });
});

// The gaps between rows follow the server's turns. The hover row (time and Copy) always stands
// 4 px under its message and is 24 px tall, so whatever follows a message stands at least a
// turn's gap (32) below it: the row never covers the next item, whatever that item is.
describe("the gaps between rows", () => {
  function rhythms(items: ConversationViewItem[], status: Partial<ConversationViewStatus> = {}) {
    const reader = {
      id: "c", lens: "full", coverage: 9, entryPhase: "ready", restorationAnchor: null, restorationAttempt: 0,
      pages: [{ conversation_id: "c", protocol_version: 1, projection_version: 1, lens: "full", scope: { kind: "timeline", key: null }, items, older: null, newer: null, body_bytes: 0 }],
      status: { turn_key: null, pending_permission: null, pending_user_input: null, ...status }, discardedBodies: 0, openTools: new SvelteSet<string>(),
      isExpanded: () => false, expand: async () => {}, load: async () => {}, textBodyReady: () => {}, failTextRestoration: () => {}, body: async () => "", receipts: async () => ({ receipts: [] })
    } as unknown as ConversationViewReader;
    const html = render(ProjectedTranscript, { props: { reader, models: [], ownSenderLabel: "owner" } }).body;
    return { html, gaps: [...html.matchAll(/data-conversation-view-key="([^"]+)"[^>]*data-rhythm="([^"]+)"/g)].map(([, key, rhythm]) => `${key}:${rhythm}`) };
  }
  const row = (key: string, sequence: number, turn: string | null, value: { kind: string; [field: string]: unknown }): ConversationViewItem => ({
    kind: "row", key, row_kind: value.kind, sender_message_id: null, source_sequence: sequence,
    order: { sequence, slot: 0 }, changed_through_sequence: sequence, created_at: 1, turn_key: turn, work_group_key: null,
    fold_rule: "never", body: { kind: "inline", value }
  } as unknown as ConversationViewItem);
  const turn = (sequence: number, latest: string, settled = true): ConversationViewItem => ({
    kind: "turn", key: `turn:e${sequence}`, order: { sequence, slot: 1 }, changed_through_sequence: sequence, settled, stopped: false,
    started_at_unix_milliseconds: 1000, ending: "completed", duration_seconds: 16, tool_call_count: 0, folded_message_count: 0,
    latest_message_key: latest, is_latest: false
  } as ConversationViewItem);
  const text = (words: string) => [{ piece: "text", text: words }];
  const fromAgent = (words: string) => ({ kind: "prompt", content: text(words), sender_label: "Release notes draft",
    sender: { kind: "ticket", id: "t_release" }, mode: "steer", sent_at_unix_milliseconds: 1000 });
  const sent = (words: string) => ({ kind: "message_to_agent", content: text(words), recipient: { kind: "ticket", id: "t_settings" }, delivery_failure: null });
  const said = (words: string) => ({ kind: "agent_message", content: text(words), to_owner: true });
  // The server's turn is the one boundary of a piece of work. A message between agents inside
  // a turn is one item row among its others; a new turn, or the person's own message, is set apart.
  it("keeps one turn's rows together and sets apart only the person's messages, the room under a message, and a new turn", () => {
    const { gaps } = rhythms([
      row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 }),
      turn(1, "e7"), row("e2", 2, "turn:e1", sent("Where are you?")), row("e3", 3, "turn:e1", sent("Where are you?")),
      row("e4", 4, "turn:e1", fromAgent("In review.")), row("e5", 5, "turn:e1", sent("And you?")),
      row("e6", 6, "turn:e1", said("Both are moving.")), row("e7", 7, "turn:e1", said("One waits on a test.")),
      // Another agent's message opens the next turn: the gap stands above it, and it stays with its turn.
      row("e8", 8, null, fromAgent("Is the build green?")), turn(8, "e9"), row("e9", 9, "turn:e8", said("It is green.")),
    ], { rest: {} } as Partial<ConversationViewStatus>);
    // Each turn's "Worked for" line stands after the turn's last row.
    expect(gaps).toEqual(["e1:first", "e2:turn", "e3:row", "e4:row", "e5:row", "e6:block", "e7:break", "turn:e1:turn", "e8:turn", "e9:block", "turn:e8:turn"]);
  });
  it("keeps a sender-less refused message from another agent, and a line outside every turn, with the turn's rows", () => {
    const { gaps } = rhythms([
      row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 }),
      turn(1, "e5"), row("e2", 2, "turn:e1", sent("Where are you?")),
      // A refused message can arrive with no sender: its label says it is another agent's.
      row("e3", 3, "turn:e1", { kind: "prompt_refused", content: text("In review."), sender_label: "Release notes draft", reason: "backend_rejected_prompt", refusal_detail: null }),
      row("e4", 4, null, { kind: "system_notice", notice_text: "Claude could not save conversation history." }),
      row("e5", 5, "turn:e1", sent("And you?")),
    ], { rest: {} } as Partial<ConversationViewStatus>);
    expect(gaps).toEqual(["e1:first", "e2:turn", "e3:row", "e4:row", "e5:row", "turn:e1:block"]);
  });
  it("stands the agent's text still arriving a turn's gap under a message and a block's gap under a row", () => {
    const own = row("e1", 1, null, { kind: "prompt", content: text("Ask both"), sender_label: "owner", sender: { kind: "owner", id: "owner" }, mode: "queue", sent_at_unix_milliseconds: 1000 });
    const live = { rest: {}, live_output: { runtime_epoch: "r", turn_key: "turn:e1", version: 1, byte_count: 5, reference: { body_id: "live", version: "v1" } } } as unknown as Partial<ConversationViewStatus>;
    const gapOf = (items: ConversationViewItem[]) => rhythms(items, live).gaps.find(gap => gap.startsWith("live-output:"));
    expect(gapOf([own, turn(1, "e2", false), row("e2", 2, "turn:e1", sent("Where are you?"))])).toBe("live-output:block");
    expect(gapOf([own, turn(1, "e2", false), row("e2", 2, "turn:e1", said("Both are moving."))])).toBe("live-output:turn");
  });
});
