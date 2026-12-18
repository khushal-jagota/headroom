import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import { conversationState, copyText, dockStatusFrom, type ConversationStateFacts, type DockStatus, interruptedFrom, paneFailureFrom, paneHeadStatus, paneTitleFor } from "../src/lib/conversation/dockPresentation";
import ConversationDockRow from "../src/components/conversation/ConversationDockRow.svelte";
import { conversationMenuRows } from "../src/lib/pageHeader/logic/conversationMenu";

const quiet: ConversationStateFacts = { readOnly: false, activityUncertain: false, activity: "idle", workerSetup: false, elapsed: null };

describe("the opened pane's top bar", () => {
  it("names who the conversation is with, from the page or else the role", () => {
    expect(paneTitleFor("Vylo pricing and launch", "Manager")).toBe("Vylo pricing and launch");
    expect(paneTitleFor("  ", "Chief")).toBe("Chief of Staff");
    expect(paneTitleFor(null, "Worker")).toBe("Worker");
  });

  it("shows one clock for the turn and its background work, leaving asks to the ask card", () => {
    expect(paneHeadStatus(quiet)).toBeNull();
    for (const activity of ["working", "background"] as const)
      expect(paneHeadStatus({ ...quiet, activity, elapsed: "2m 14s" })).toEqual({ state: "working", text: "Working for 2m 14s", mark: "spinner" });
    expect(paneHeadStatus({ ...quiet, activity: "waiting_for_you" })).toBeNull();
    expect(conversationState({ ...quiet, activity: "waiting_for_you", waitingFor: "approval" })).toMatchObject({ state: "waiting", text: "Needs your approval", mark: "dot" });
    expect(conversationState({ ...quiet, waitingOnPage: "approval" }).text).toBe("Needs your approval");
    for (const facts of [{ workerSetup: true }, { activity: "starting" as const }])
      expect(paneHeadStatus({ ...quiet, ...facts })).toMatchObject({ state: "setting-up", text: "Setting up", mark: "spinner" });
    // A machine Panels cannot read says the dock's words, with a still dot and no clock,
    // also while its setup is recorded (owner, A4 in the opened view).
    for (const facts of [{ activity: "working" as const }, { workerSetup: true }, { activity: "waiting_for_you" as const }]) {
      expect(paneHeadStatus({ ...quiet, ...facts, activityUncertain: true }))
        .toEqual({ state: "offline", text: "Machine offline", mark: "dot" });
    }
    expect(paneHeadStatus({ ...quiet, activity: "working", readOnly: true })?.text).toBe("Past conversation · read only");
  });

  it("says a failure honestly, from what last happened", () => {
    expect(paneFailureFrom({ lastBoundaryFailed: true, latestKind: "turn_ended" })).toBe("turn_failed");
    // A refused message is the newest thing; the failed turn before it is not repeated.
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt_refused" })).toBe("not_delivered");
    expect(paneFailureFrom({ lastBoundaryFailed: true, latestKind: "prompt_refused" })).toBe("not_delivered");
    // A message sent after a failure is the person moving on.
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt" })).toBeNull();
    expect(paneFailureFrom({ lastBoundaryFailed: false, latestKind: "prompt_uncertain" })).toBeNull();
    // The failure's callout in the thread says it; the top bar does not say it again.
    expect(paneHeadStatus({ ...quiet, failure: "turn_failed" })).toBeNull();
    expect(conversationState({ ...quiet, failure: "turn_failed" })).toMatchObject({ state: "failed", text: "Turn failed", mark: "alert" });
    expect(conversationState({ ...quiet, failure: "not_delivered" })).toMatchObject({ state: "undelivered", text: "Message not delivered", mark: "alert" });
    expect(paneHeadStatus({ ...quiet, failure: "turn_failed", readOnly: true })?.state).toBe("read-only");
  });

  it("reads one state in one order: waiting, failed, working, setting up, interrupted, idle", () => {
    const all = { ...quiet, activity: "waiting_for_you" as const, failure: "turn_failed" as const, workerSetup: true, interrupted: true };
    expect(conversationState(all).state).toBe("waiting");
    expect(conversationState({ ...all, activity: "working" }).state).toBe("failed");
    expect(conversationState({ ...all, activity: "working", failure: "not_delivered" }).state).toBe("undelivered");
    expect(conversationState({ ...all, activity: "background" }).state).toBe("failed");
    expect(conversationState({ ...all, activity: "background", failure: "not_delivered" }).state).toBe("undelivered");
    expect(conversationState({ ...all, activity: "working", failure: null }).state).toBe("working");
    expect(conversationState({ ...all, activity: "idle", failure: null }).state).toBe("setting-up");
    expect(conversationState({ ...all, activity: "idle", failure: null, workerSetup: false })).toMatchObject({ state: "interrupted", text: "Interrupted", mark: "stop" });
    expect(conversationState(quiet)).toMatchObject({ state: "idle", text: "", mark: null });
  });

  it("knows a stopped turn from what last happened", () => {
    expect(interruptedFrom({ kind: "turn_stopped" })).toBe(true);
    expect(interruptedFrom({ kind: "turn_ended", ending: "interrupted" })).toBe(true);
    expect(interruptedFrom({ kind: "turn_ended", ending: "completed" })).toBe(false);
    expect(interruptedFrom({ kind: "prompt" })).toBe(false);
    expect(interruptedFrom(null)).toBe(false);
  });
});

describe("the dock's status line", () => {
  const clocks = { offline: false, turnClock: "2m 14s" };
  const status = (facts: Partial<ConversationStateFacts>, offline = false) =>
    dockStatusFrom({ ...clocks, offline, conversation: { ...quiet, ...facts } });
  it("says the agent's activity, whatever else waits", () => {
    expect(status({ workerSetup: true })).toEqual({ kind: "setting-up", clock: null });
    expect(status({ activity: "working" })).toEqual({ kind: "working", clock: "2m 14s" });
    const failedSend = rest(status({ activity: "background", failure: "not_delivered" }));
    expect(failedSend).toContain("Message not delivered");
    expect(failedSend).toContain("2m 14s");
    expect(status({})).toEqual({ kind: "idle", clock: null });
    // A failure, a stop or a proposal on the page says itself elsewhere; the dock says Idle.
    for (const facts of [{ waitingOnPage: "approval" as const },
      { failure: "turn_failed" as const }, { failure: "not_delivered" as const }, { interrupted: true }]) {
      expect(status(facts)).toEqual({ kind: "idle", clock: null });
    }
    // A proposal on the page does not stop the agent: a running turn still says Working.
    expect(status({ activity: "working", waitingOnPage: "approval" })).toEqual({ kind: "working", clock: "2m 14s" });
  });
  it("says only Machine offline while the machine cannot be read, setting up or not", () => {
    expect(status({ activityUncertain: true, workerSetup: true }, true)).toEqual({ kind: "offline", clock: null });
    expect(status({ activityUncertain: true, activity: "working" }, true)).toEqual({ kind: "offline", clock: null });
  });
  const rest = (status: DockStatus, props: Record<string, unknown> = {}) =>
    render(ConversationDockRow, { props: { onToggle: () => {}, status, ...props } }).body.replace(/<!--[^]*?-->/g, "");
  // Risk: a running turn with an open ask read "Working" in the dock while the rest of the app
  // said it waits. Every reader draws the server's one activity. The open row is the open
  // conversation's only live clock, so it must keep its status, readable, once opened.
  it("says a running turn with an open ask waits, in the closed and the open dock row and the conversation state", () => {
    for (const waitingFor of ["approval", "answer"] as const) {
      const facts = { ...quiet, activity: "waiting_for_you" as const, waitingFor, elapsed: "41s" };
      const words = waitingFor === "approval" ? "Needs your approval" : "Needs your answer";
      const dock = dockStatusFrom({ conversation: facts, offline: false, turnClock: "41s" });
      const readers = { closed: rest(dock), open: rest(dock, { opened: true }), state: conversationState(facts).text };
      for (const html of Object.values(readers)) {
        expect(html).toContain(words);
        expect(html).not.toContain("Working");
        expect(html).not.toContain('data-conversation-system-mark="spinner"');
      }
      expect(readers.open.match(/<span class="c2-rest-status[^>]*>/)?.[0]).not.toContain("aria-hidden");
    }
  });
});

describe("the options menu's workspace fact", () => {
  it("copies the path, and says Copied only when the clipboard took it", async () => {
    const written: string[] = [];
    expect(await copyText("/Users/k/panels", { writeText: async (text: string) => { written.push(text); } })).toBe(true);
    expect(written).toEqual(["/Users/k/panels"]);
    expect(await copyText("/x", { writeText: async () => { throw new Error("denied"); } })).toBe(false);
    expect(await copyText("/x", undefined)).toBe(false);
  });
});

describe("the open conversation's options in the page's ••• menu", () => {
  const actions = { stop: () => {}, startNew: () => {}, openHistory: () => {}, copyWorkspace: () => {} };
  const rows = (readOnly: boolean, stoppable: boolean) => conversationMenuRows(
    { readOnly, stoppable, hasHistory: true, workspaceFolder: "/srv/t/worktree" }, actions)
    .map(row => "run" in row && row.confirm ? `${row.label} (asks)` : row.label);

  it("leads with Stop while a turn is open, and asks before New conversation ends the current one", () => {
    expect(rows(false, true)).toEqual(["Stop the agent", "New conversation (asks)", "Earlier conversations…", "Copy workspace path"]);
    expect(rows(false, false)).toEqual(["New conversation (asks)", "Earlier conversations…", "Copy workspace path"]);
  });

  it("offers a read-only conversation nothing that changes it", () => {
    expect(rows(true, true)).toEqual(["Earlier conversations…", "Copy workspace path"]);
  });
});
