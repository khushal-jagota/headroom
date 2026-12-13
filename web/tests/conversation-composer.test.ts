import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import ComposerWithQueryClient from "./fixtures/ComposerWithQueryClient.svelte";

const base = { draftKey: "conversation-composer", onSend: async () => "accepted" as const };
const ask = {
  askId: "a-1", title: "Upload build 41", detail: "xcrun altool --upload-app", options: [
    { option_id: "allow", label: "Allow once", option_kind: "allow_once" as const },
    { option_id: "deny", label: "Deny", option_kind: "reject_once" as const }]
};


describe("the composer's controls row", () => {

  it("always ends in a send round, quiet and unavailable while there is nothing to send", () => {
    const { body } = render(ComposerWithQueryClient, { props: base });
    expect(body).toMatch(/<button[^>]*class="chat-send"[^>]*data-conversation-send/);
    expect(body).toMatch(/data-conversation-send[^>]*disabled|disabled[^>]*data-conversation-send/);
    expect(body).not.toContain("data-conversation-stop");
    expect(body).toContain('d="M12 19V5M5 12l7-7 7 7"');
  });

  it("makes the round Stop its last control while a turn works with nothing waiting on the person", () => {
    const { body } = render(ComposerWithQueryClient, { props: { ...base, running: true, onStop: () => {} } });
    expect(body).toMatch(/<button[^>]*class="chat-send stop"[^>]*data-conversation-stop/);
    expect(body).not.toContain("data-conversation-ask-stop");
    expect(body.match(/data-conversation-stop/g)?.length).toBe(1);
  });
});

describe("a question asked in the composer's place", () => {
  it("has no confirm pill and no Stop; the answer well keeps its round send, drawn inside it", () => {
    const userInput = { requestId: "q-1", questions: [
      { question_id: "a", header: "Style", question: "Which style?", multi_select: false, allow_other: true, options: [{ label: "Soft", description: "" }] },
      { question_id: "b", header: "Tone", question: "Which tone?", multi_select: false, allow_other: false, options: [{ label: "Warm", description: "" }] }
    ] };
    const { body } = render(ComposerWithQueryClient, { props: { ...base, running: true, userInput, onStop: () => {} } });
    expect(body).not.toContain("data-conversation-ask-primary");
    expect(body).toMatch(/<button[^>]*class="chat-send[^"]*chat-ask-send[^"]*"[^>]*data-conversation-send[^>]*disabled/);
    expect(body).not.toContain("data-conversation-stop");
    expect(body).not.toContain("chat-ask-stop");
    expect(body).not.toContain(">Stop turn<");
    // The send is drawn inside the well: its round is a span in the button.
    expect(body).toMatch(/class="chat-send chat-ask-send[^"]*"[^>]*>(<!--[^>]*-->)*<span class="chat-ask-send-round"/);
  });
});

describe("a permission ask in the composer's place", () => {
  it("draws no Stop, no pen and no mode chip; the well keeps its round send and says Or write a reply", () => {
    const { body } = render(ComposerWithQueryClient, { props: { ...base, running: true, ask, onStop: () => {}, onCancelTurn: () => {} } });
    // The ask's bottom row is the answer well only; the header's menu stops the agent.
    expect(body).not.toContain("data-conversation-stop");
    expect(body).not.toContain("chat-ask-stop");
    expect(body).not.toContain("cv-ask-stop");
    expect(body).not.toContain(">Stop turn<");
    expect(body).not.toContain("data-conversation-ask-primary");
    expect(body).not.toContain("data-conversation-send-mode");
    expect(body).toMatch(/<button[^>]*class="chat-send[^"]*chat-ask-send[^"]*"[^>]*data-conversation-send[^>]*disabled/);
    expect(body).not.toContain("chat-ask-pen");
    expect(body).not.toContain('data-conversation-ask-action="cancel_turn"');
    expect(body).toContain('placeholder="Or write a reply"');
  });
});

describe("a send from the dock that was not delivered", () => {
  it("says why under the box as one system line with the failure dot, the words kept above it", () => {
    const { body } = render(ComposerWithQueryClient, { props: { ...base, undeliveredReason: "The machine is offline" } });
    expect(body).toMatch(/data-conversation-system-mark="failure"[\s\S]*Not delivered\. The machine is offline\./);
    expect(body).toContain("data-conversation-undelivered-note");
  });
});
