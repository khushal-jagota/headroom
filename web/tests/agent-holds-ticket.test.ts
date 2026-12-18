import { WORKER_STATUS_LABEL, ticketStatusLabel } from "../../server/tickets/logic/status_presentation";
import { describe, expect, it } from "vitest";
import {
  managerHeading,
  ticketFacts,
  ticketPageMark,
  workspaceMark
} from "./support/screenReadings";

// Whether a worker has a Ticket has one answer, the server's group. These tests hold every
// screen to that one answer.
describe("a worker that holds the claim but is between turns", () => {
  // The wakeup system writes `agent_owned` when it sends a worker its step, and the claim
  // stands until the step comes back. A worker that ends its turn to wait on a long job
  // is in exactly this state, which happens constantly.
  const held = ticketFacts({ ticket_status: "agent_owned" });

  it("still reads as the agent's on every screen", () => {
    // The sidebar row is idle: no mark, so nothing claims a turn that is not running.
    expect(workspaceMark(held)).toBeNull();
    expect(managerHeading(held)).toBe(WORKER_STATUS_LABEL);
    expect(ticketPageMark(held)).toBe("current-running");
    expect(ticketStatusLabel(held.ticket_status)).toBe(WORKER_STATUS_LABEL);
    // Old decision receipts still carry the former status name.
    expect(ticketStatusLabel("agent")).toBe(WORKER_STATUS_LABEL);
  });
});

describe("a live turn with no claim behind it", () => {
  it("reads the same, so neither fact alone is the carrier", () => {
    const running = ticketFacts({ working: true });
    expect(workspaceMark(running)).toBe("Working");
    expect(ticketPageMark(running)).toBe("current-running");
  });
});

describe("a broken worker", () => {
  // Errored outranks the claim everywhere, so the reader is told the worker stopped
  // rather than that it is still going.
  const broken = ticketFacts({ ticket_status: "agent_owned", last_turn_failed: true });

  it("is named before the work it holds", () => {
    expect(workspaceMark(broken)).toBe("Errored");
    expect(managerHeading(broken)).toBe("Errored");
    expect(ticketPageMark(broken)).toBe("errored");
  });
});

describe("a proposal parked for an agent while its Worker's turn still runs", () => {
  // The Manager page and the iPhone used to disagree here. The sidebar names no group: its
  // row shows the one mark that outranks the rest.
  it("reads as awaiting the agent on every screen that names its group", () => {
    const parked = ticketFacts({ ticket_status: "awaiting_approval", ceiling_holder: { kind: "chief", id: "chief" }, working: true });
    // The sidebar row shows its one mark: the running turn outranks the grey Review icon.
    expect(workspaceMark(parked)).toBe("Working");
    expect(managerHeading(parked)).toBe("Awaiting an agent's approval");
    expect(ticketPageMark(parked)).toBe("current-awaiting-approval");
  });
});
