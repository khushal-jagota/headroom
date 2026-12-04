import { describe, expect, it, vi } from "vitest";
import { ticketMenuGroups } from "../src/lib/pageHeader/logic/ticketMenu";
import { recheckWorkerCleanup, workerCleanupMessage } from "../src/lib/workerCleanup";

const labels = (terminal: boolean, backlogged: boolean): string[][] => ticketMenuGroups(
  { terminal, backlogged, busy: false, machineName: "VPS 1", startingBranch: null },
  { setBacklogged: () => {}, moveMachine: () => {}, saveStartingBranch: () => {}, recheckCleanup: () => {} }
).map(group => group.map(entry => entry.value === undefined ? entry.label : `${entry.label} (${entry.value})`));

describe("the Ticket's menu", () => {
  it("offers deferral or resume with the move, the branch and the cleanup check", () => {
    expect(labels(false, false)).toEqual([
      ["Backlog ticket", "Move machine… (VPS 1)", "Starting branch (Project default)"],
      ["Recheck Worker cleanup"]
    ]);
    expect(labels(false, true)[0][0]).toBe("Resume ticket");
  });

  it("keeps only what a done or cancelled Ticket can still do, and its starting branch", () => {
    expect(labels(true, true)).toEqual([["Starting branch (Project default)"], ["Recheck Worker cleanup"]]);
  });
});

it("rechecks exact cleanup and preserves an unproven result without a start request", async () => {
  const requests: Array<{ url: string; method: string }> = [];
  vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
    requests.push({ url: input, method: String(options.method) });
    return new Response(JSON.stringify({ complete: false, reason: "Recorded tool remains" }), { status: 200 });
  });
  try {
    const result = await recheckWorkerCleanup("ended ticket");
    expect(requests).toEqual([{ url: "/api/tickets/ended%20ticket/recheck-worker-cleanup", method: "POST" }]);
    expect(workerCleanupMessage(result)).toBe("Worker cleanup not proven. Recorded tool remains");
  } finally { vi.unstubAllGlobals(); }
});
