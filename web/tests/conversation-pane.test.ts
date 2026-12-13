import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from "node:fs";
import PaneWithQueryClient from "./fixtures/PaneWithQueryClient.svelte";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";
import type { CredentialRequestRowBody } from "../src/lib/conversation/view/contracts";
import { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";

const base = { conversationId: "c-1", draftKey: "conversation-pane", onSend: async () => "accepted" as const };
const ask = { askId: "a-1", title: "Upload build 41", detail: null, options: [{ option_id: "allow", label: "Allow once", option_kind: "allow_once" as const }] };
const userInput = { requestId: "q-1", questions: [
  { question_id: "a", header: "Style", question: "Which style?", multi_select: false, allow_other: true, options: [{ label: "Soft", description: "" }] }
] };
const keyRequest: CredentialRequestRowBody = {
  kind: "credential_request", request_id: "r-1", name: "SENTRY_AUTH_TOKEN", provider: "Sentry",
  use: "Upload dSYMs from CI.", auth_kind: "bearer", header_name: null, fields: null, help: null, help_url: null,
  replacement: null, state: "pending", credential: null, delivery: null
};

/** A message the server holds for the busy agent, as the ledger hands it to the pane. */
function held(key: string, text: string): SentMessage {
  return {
    messageId: key, restored: true, fromServer: true, conversationId: "c-1", content: [{ piece: "text", text }],
    senderLabel: "owner", mode: "queue", sentAtUnixMilliseconds: 1,
    fate: { kind: "held", heldPromptId: `hp-${key}`, position: 1, count: 1, queueReason: null }
  };
}

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8") as string;

describe("a waiting ask in the docked conversation", () => {
  it("is the composer at rest, and the dock line gives it the preview's room", () => {
    for (const [props, label] of [
      [{ ask }, "Needs your permission"],
      [{ userInput }, "Needs your answer"]
    ] as const) {
      const body = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest", ...props } }).body;
      expect(body).toContain(label);
      expect(body).toContain("data-conversation-rest-ask-below");
    }
    const quiet = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest" } }).body;
    expect(quiet).toContain("data-conversation-rest-bar");
    expect(quiet).not.toContain("data-conversation-rest-ask-below");
  });
});

// Risk: a pending key request taking over the composer again. It hid the text box for hours,
// and a second request split between the composer and Chat.
describe("a pending key request", () => {
  it("stays in Chat as its card, and the composer keeps its text box", () => {
    const rows = [
      { key: "e1", kind: "credential_request" as const, sequence: 1, createdAt: 1, request: keyRequest },
      { key: "e2", kind: "credential_request" as const, sequence: 2, createdAt: 2, request: { ...keyRequest, request_id: "r-2", provider: "PostHog" } }
    ];
    const body = render(PaneWithQueryClient, { props: { ...base, conversationState: "opened", rows } }).body;
    expect(body.match(/data-credential-request="r-[12]"/g)).toEqual(['data-credential-request="r-1"', 'data-credential-request="r-2"']);
    const box = body.indexOf("data-conversation-box");
    expect(box).toBeGreaterThan(-1);
    expect(body.slice(box)).not.toContain("data-credential-request");
    expect(body).toContain("data-conversation-input");
    expect(body).not.toContain("data-conversation-ask-open");
  });
});

describe("the header", () => {
  it("shows archive preparation until the reader recovers", () => {
    const reader = new ConversationViewReader("c-1", "focus", true);
    const pane = () => render(PaneWithQueryClient, {
      props: { ...base, conversationState: "opened", readOnly: true, reader }
    }).body;
    reader.preparingHistory = true;
    expect(pane()).toContain("Preparing conversation history");
    expect(pane()).not.toContain("The conversation did not load");
    reader.preparingHistory = false;
    expect(pane()).not.toContain("Preparing conversation history");
    reader.close();
  });

  it("says the dock's state while the Worker is set up: no setup step, Machine offline when the Mac is away", () => {
    const workerSetup = { step: "preparing_workspace" as const, began_at: 1, machine_id: "mac" };
    const setting = render(PaneWithQueryClient, { props: { ...base, conversationState: "rest", workerSetup } }).body.replace(/<!--[^]*?-->/g, "");
    // The shared system line with its spinner; the clock joins once the page is live.
    expect(setting).toMatch(/<div class="cv-system-line[^>]*data-conversation-rest-line[^>]*><div[^>]*><span[^>]*data-conversation-system-mark="spinner"[^]*?<span class="cv-system-line-words[^>]*>Setting up</);
    expect(setting).not.toContain("preparing workspace");
    for (const conversationState of ["opened", "rest"] as const) {
      const body = render(PaneWithQueryClient, { props: { ...base, conversationState, workerSetup, activityUncertain: true } }).body.replace(/<!--[^]*?-->/g, "");
      expect(body).toContain(">Machine offline</span>");
      expect(body).not.toContain("Setting up");
      expect(body).not.toContain('data-conversation-system-mark="spinner"');
    }
  });
});

describe("queued messages in the pane", () => {
  it("wait in the tray on the composer's top edge, one line each, not in the thread", () => {
    const { body } = render(PaneWithQueryClient, {
      props: { ...base, conversationState: "opened", running: true, supportsSteer: true, outgoingMessages: [held("a", "After that, log each 429")] }
    });
    const content = body.indexOf("data-conversation-content");
    const stack = body.indexOf("data-conversation-held-stack");
    expect(content).toBeGreaterThan(-1);
    expect(stack).toBeGreaterThan(body.indexOf("data-conversation-composer"));
    expect(stack).toBeLessThan(body.indexOf("data-conversation-held-row"));
    expect(stack).toBeLessThan(body.indexOf("data-conversation-box"));
    const tray = body.slice(stack, body.indexOf("data-conversation-box"));
    expect(tray).toContain("After that, log each 429");
    expect(tray).not.toContain("c2-bubble");
    expect(tray).not.toContain("Queued ·");
    expect(tray).not.toContain("data-conversation-held-more");
    // One anchoring rule for every state: a short thread reads from the top.
    expect(body).not.toContain("data-anchor-end");
  });

  it("go back to the composer on Edit: out of the queue first, then the words after any draft, still in Queue", () => {
    // Edit is a click and the tests run without a DOM; the wiring is read from the source.
    const pane = source("../src/components/conversation/ConversationPane.svelte");
    const composer = source("../src/components/conversation/ConversationComposer.svelte");
    // The write's own answer decides: a message that the server did not discard keeps its words in the thread.
    expect(pane).toMatch(/async function editHeldPrompt\(heldPromptId: string, words: string\): Promise<void> \{[\s\S]*?if \(await onDiscardHeldPrompt\(heldPromptId, true\) === false\) return;[\s\S]*?origin !== conversationId[\s\S]*?composer\.takeBackQueuedWords\(words\);/);
    expect(pane).toContain("bind:this={composerHandle}");
    expect(composer).toMatch(/export function takeBackQueuedWords\(words: string\): void \{\s*deliveryMode = "queue";\s*const settled = text\.trimEnd\(\);\s*setText\(settled === "" \? words : `\$\{settled\}\\n\\n\$\{words\}`\);/);
  });
});
