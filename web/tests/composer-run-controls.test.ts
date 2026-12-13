import { describe, expect, it } from "vitest";
import { applyComposerRunSelectionIntent, resolveComposerRunControls } from "../src/lib/conversation/runControls/logic/runSelection";
import type { ComposerRunControlsInput, ComposerRunSelectionIntent } from "../src/lib/conversation/runControls/contracts";
import { sendBodyFor } from "../src/lib/conversation/composer";
import type { BackendSnapshot } from "../src/lib/conversation/wire";

function runInput(overrides: Partial<ComposerRunControlsInput>): ComposerRunControlsInput {
  return {
    selection: null,
    backendKey: "claude",
    conversationExists: true,
    running: false,
    current: { backendKey: "claude", model: "opus", reasoningEffort: "high" },
    models: [],
    backends: [],
    drivers: [],
    effortOptions: [],
    startsOnModel: null,
    startsOnReasoningEffort: null,
    inputDisabled: false,
    hasSendableContent: true,
    sendsInFlight: 0,
    ...overrides
  };
}

describe("a pick is whole", () => {
  // The run keys a send carries after the person's picks, measured against what runs now.
  function runKeysAfter(input: ComposerRunControlsInput, intents: ComposerRunSelectionIntent[]) {
    const selection = intents.reduce((picked, intent) =>
      applyComposerRunSelectionIntent({ ...input, selection: picked }, intent), input.selection);
    const runSelection = resolveComposerRunControls({ ...input, selection }).carriedRunSelection;
    const message = { content: [{ piece: "text" as const, text: "words" }], senderLabel: "owner", mode: "steer" as const, messageId: "m", sentAtUnixMilliseconds: 1 };
    const body = sendBodyFor({ message, runsNow: input.current, selection: runSelection, conversationId: input.conversationExists ? "c" : null });
    return Object.fromEntries(Object.entries(body).filter(([key]) => ["backend_key", "model", "reasoning_effort"].includes(key)));
  }

  it("carries no run keys without a pick, the first message of a new conversation included", () => {
    expect(runKeysAfter(runInput({}), [])).toEqual({});
    expect(runKeysAfter(runInput({ conversationExists: false, startsOnModel: "opus", startsOnReasoningEffort: "high" }), [])).toEqual({});
  });

  it("carries the backend and current model with an effort-only change", () => {
    expect(runKeysAfter(runInput({}), [{ intent: "choose_model", model: "opus", reasoningEffort: "low" }]))
      .toEqual({ backend_key: "claude", model: "opus", reasoning_effort: "low" });
  });

  it("carries a chosen model default effort as null, with the backend and model", () => {
    expect(runKeysAfter(runInput({}), [{ intent: "choose_model", model: "sonnet", reasoningEffort: null }]))
      .toEqual({ backend_key: "claude", model: "sonnet", reasoning_effort: null });
  });

  it("carries nothing, and cannot send, for a backend switched to with no model to run it on", () => {
    const codex: BackendSnapshot = { backend_key: "codex", installed: true, executable_path: null, version: null, identity: null,
      available_models: [], reasoning_effort_options: [], default_model_id: null, cached_usage: null, update_advisory: null, diagnoses: [] };
    const input = runInput({ conversationExists: false, backends: [codex], current: { backendKey: "claude", model: "opus", reasoningEffort: "high" } });
    expect(runKeysAfter(input, [{ intent: "choose_backend", backendKey: "codex" }])).toEqual({});
    const selection = applyComposerRunSelectionIntent(input, { intent: "choose_backend", backendKey: "codex" });
    expect(resolveComposerRunControls({ ...input, selection }).submit).toMatchObject({ disabled: true, title: "Choose a model first" });
  });

  it("carries nothing for a pick equal to what runs now", () => {
    expect(runKeysAfter(runInput({}), [{ intent: "choose_model", model: "opus", reasoningEffort: "high" }])).toEqual({});
  });
});

describe("delivery mode only matters while a turn runs", () => {
  it("offers no choice with nothing running, and a send starts the next turn", () => {
    const view = resolveComposerRunControls(runInput({ running: false, deliveryMode: "queue", supportsSteer: true }));
    expect(view.showDeliveryMode).toBe(false);
    expect(view.deliveryMode).toBe("steer");
    expect(view.submit.ariaLabel).toBe("Send this message");
  });

  it("keeps the person's choice while a turn runs", () => {
    const view = resolveComposerRunControls(runInput({ running: true, deliveryMode: "queue", supportsSteer: true }));
    expect(view.showDeliveryMode).toBe(true);
    expect(view.deliveryModes).toEqual(["steer", "queue", "send_now"]);
    expect(view.deliveryMode).toBe("queue");
    expect(view.submit.ariaLabel).toBe("Queue this message");
  });

  it("never offers or defaults to Steer for a turn that cannot take one", () => {
    const view = resolveComposerRunControls(runInput({ running: true, deliveryMode: "steer", supportsSteer: false }));
    expect(view.deliveryModes).toEqual(["queue", "send_now"]);
    expect(view.deliveryMode).toBe("queue");
  });

  it("does not offer Steer into a turn blocked on the person: the message waits, or ends the turn", () => {
    // The turn reads nothing new until the ask is answered (a Claude turn admits a steer but
    // only reads it after the parked tool call returns), so Steer would sit unread.
    const view = resolveComposerRunControls(runInput({ running: true, deliveryMode: "steer", supportsSteer: true, askWaiting: "holds" }));
    expect(view.showDeliveryMode).toBe(true);
    expect(view.deliveryModes).toEqual(["queue", "send_now"]);
    expect(view.deliveryMode).toBe("queue");
    expect(view.submit.ariaLabel).toBe("Hold this message until the turn ends");
    // The same choice comes back once the ask is answered.
    expect(resolveComposerRunControls(runInput({ running: true, deliveryMode: "steer", supportsSteer: true, askWaiting: null })).deliveryMode).toBe("steer");
  });

  it("sends words written under a question as its answer, with no delivery choice", () => {
    const view = resolveComposerRunControls(runInput({ running: true, deliveryMode: "steer", supportsSteer: true, askWaiting: "answers" }));
    expect(view.showDeliveryMode).toBe(false);
    expect(view.submit.ariaLabel).toBe("Send this as your answer");
  });
});

describe("Stop and Send", () => {
  it("shows Stop only while the turn works: waiting on an ask is not working, so the round is Send", () => {
    expect(resolveComposerRunControls(runInput({ running: true, askWaiting: null })).showStop).toBe(true);
    for (const askWaiting of ["holds", "answers"] as const) {
      const waiting = resolveComposerRunControls(runInput({ running: true, askWaiting, hasSendableContent: false }));
      expect(waiting.showStop).toBe(false);
      // Send stands in its place, unavailable until there is a draft, available once there is.
      expect(waiting.submit.disabled).toBe(true);
      expect(resolveComposerRunControls(runInput({ running: true, askWaiting, hasSendableContent: true })).submit.disabled).toBe(false);
    }
    expect(resolveComposerRunControls(runInput({ running: false })).showStop).toBe(false);
  });
});
