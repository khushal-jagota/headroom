import { describe, expect, it } from "vitest";
import {
  managerHeading,
  ticketFacts,
  ticketPageMark,
  workspaceHeading
} from "./support/screenReadings";

// Whose Ticket it is has one answer, the server's group, from the ownership mode of the
// Ticket's current Stage. These tests hold every
// screen to that one answer, so no screen can go back to deciding it for itself.
describe("a Stage the worker owns", () => {
  // Thirteen of the fourteen shipped Worker types declare the Brief worker-owned, so
  // this is what an ordinary agent Ticket looks like while a worker writes its Brief.
  const workerOwned = ticketFacts({ stage: "needs_brief" });

  it("is never named as the owner's work", () => {
    expect(workspaceHeading(workerOwned)).not.toBe("Yours");
    expect(managerHeading(workerOwned)).not.toBe("Yours");
    expect(ticketPageMark(workerOwned)).not.toBe("current-assigned");
  });

  it("reads as its Worker's instead", () => {
    expect(workspaceHeading(workerOwned)).toBe("Agent owned");
    expect(ticketPageMark(workerOwned)).toBe("current-running");
  });
});

describe("a Stage the owner owns", () => {
  const userOwned = ticketFacts({ stage: "needs_brief", stage_ownership: "user" });

  it("reads as his on every screen that says so", () => {
    expect(workspaceHeading(userOwned)).toBe("Yours");
    expect(managerHeading(userOwned)).toBe("Yours");
    expect(ticketPageMark(userOwned)).toBe("current-assigned");
  });

  it("still yields to a proposal he has to approve", () => {
    const parked = ticketFacts({ stage_ownership: "user", ticket_status: "awaiting_approval" });
    expect(workspaceHeading(parked)).toBe("Needs your approval");
  });
});
