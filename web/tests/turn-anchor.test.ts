import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import TurnAnchor from "../src/components/conversation/TurnAnchor.svelte";
import ToolCallRow from "../src/components/conversation/ToolCallRow.svelte";
import type { ToolCallRow as ToolCallRowType } from "../src/lib/conversation/transcript";

describe("a turn's head", () => {
  it("opens onto the earlier messages a settled turn folded, and says how many", () => {
    const html = render(TurnAnchor, {
      props: { settled: true, durationSeconds: 420, toolCallCount: 11, foldedMessageCount: 2, onToggle: () => {} }
    }).body;
    expect(html).toContain("data-conversation-turn-fold");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Worked for 7m");
    expect(html).toContain("2 earlier messages");
    expect(html).not.toContain("tool call");
  });

  it("stays a plain line where the reading already shows everything", () => {
    const html = render(TurnAnchor, {
      props: { settled: true, durationSeconds: 420, toolCallCount: 11, foldedMessageCount: 2 }
    }).body;
    expect(html).not.toContain("<button");
    expect(html).toContain("Worked for 7m");
  });

  it("marks a running turn as live, and a finished one not", () => {
    const running = render(TurnAnchor, {
      props: { settled: false, startedAtUnixMilliseconds: Date.now(), toolCallCount: 3, onToggle: () => {} }
    }).body;
    expect(running).toContain("data-conversation-live-mark");
    const settled = render(TurnAnchor, {
      props: { settled: true, durationSeconds: 420, toolCallCount: 3, onToggle: () => {} }
    }).body;
    expect(settled).not.toContain("data-conversation-live-mark");
    const unknown = render(TurnAnchor, {
      props: { settled: false, activityUncertain: true, destinationName: "Mac 1", startedAtUnixMilliseconds: Date.now() }
    }).body;
    expect(unknown).not.toContain("data-conversation-live-mark");
    expect(unknown).toContain("Current activity on Mac 1 is unknown.");
  });

  it("keeps its live mark before the words and removes it when settled", () => {
    const running = render(TurnAnchor, {
      props: { settled: false, startedAtUnixMilliseconds: Date.now() - 75_000 }
    }).body.replace(/<!--[^]*?-->/g, "");
    expect(running).toContain('data-conversation-system-mark="spinner"');
    expect(running.indexOf('data-conversation-system-mark="spinner"')).toBeLessThan(running.indexOf("cv-system-line-words"));
    expect(running).toContain('data-conversation-alive-word="">Working</span>');
    const settled = render(TurnAnchor, { props: { settled: true, durationSeconds: 420 } }).body;
    expect(settled).toContain('data-conversation-system-line="start"');
    expect(settled).toContain('data-conversation-system-mark="check"');
    expect(settled).toContain("Worked for 7m");
  });
});

describe("a tool call row", () => {
  const base: ToolCallRowType = {
    key: "e1", kind: "tool_call", sequence: 1, createdAt: 1, toolCallId: "t1",
    title: "bash -lc 'rg -n \"rate|limit\" server/share'", toolKind: "execute",
    detail: "", startedDetail: "/w", cappedDetailSequence: null, status: "failed", progress: null
  };
  const draw = (row: ToolCallRowType) => render(ToolCallRow, {
    props: { row, conversationId: "c", openRows: new SvelteSet<string>(), wholeDetails: new SvelteMap<string, string>() }
  }).body;

  it("draws a search that found nothing as no matches, not as a failure", () => {
    const html = draw(base);
    expect(html).toContain("No matches");
    expect(html).not.toContain("Failed");
    expect(html).toContain('data-conversation-tool-outcome="no_matches"');
  });

  it("says a real failure in words and offers its output", () => {
    const html = draw({ ...base, title: "npm run check", detail: "svelte-check found 1 error" });
    expect(html).toContain("Failed");
    expect(html).toContain('aria-expanded="false"');
  });

  it("opens a call that printed nothing onto saying so", () => {
    const row = { ...base, title: "git rm web/a.ts", status: "completed" as const, detail: "" };
    const html = render(ToolCallRow, {
      props: { row, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("data-conversation-tool-no-output");
    expect(html).toContain("No output.");
    expect(html).not.toContain("data-conversation-tool-output");
  });

  it("says a call still running in the present tense, with the ring in its icon's place", () => {
    const html = draw({ ...base, title: "npm test", status: "running", detail: null });
    expect(html).toContain("Running");
    expect(html).toContain("data-conversation-live-mark");
    expect(draw({ ...base, title: "npm test", status: "completed", detail: "ok" })).not.toContain("data-conversation-live-mark");
  });

  it("opens a failed call onto its output, its problem words marked, with copy", () => {
    const row = { ...base, title: "npm run check", detail: "src/a.ts:1 error TS2304\nExit code 1" };
    const html = render(ToolCallRow, {
      props: { row, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(html).toContain("Exit code 1");
    expect(html).toContain("data-conversation-item-copy");
    expect(html).toContain('class="c2-tool-problem');
    const passed = render(ToolCallRow, {
      props: { row: { ...row, status: "completed" as const, detail: "one\ntwo" }, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(passed.replace(/<!--[^]*?-->/g, "")).toContain("one\ntwo");
    expect(passed).not.toContain("c2-tool-problem");
  });
});
