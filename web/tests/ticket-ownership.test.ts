import { describe, expect, it } from "vitest";
import {
  managerHeading,
  ticketFacts,
  ticketPageMark,
  workspaceMark
} from "./support/screenReadings";

// Whose Ticket it is has one answer, the server's group, from the ownership mode of the
// Ticket's current Stage. These tests hold every
// screen to that one answer, so no screen can go back to deciding it for itself.
describe("a Stage the worker owns", () => {
  // Thirteen of the fourteen shipped Worker types declare the Brief worker-owned, so
  // this is what an ordinary agent Ticket looks like while a worker writes its Brief.
  const workerOwned = ticketFacts({ stage: "needs_brief" });

  it("reads as its Worker's instead", () => {
    // The sidebar row shows no mark while its worker is idle.
    expect(workspaceMark(workerOwned)).toBeNull();
    expect(managerHeading(workerOwned)).toBe("Agent owned");
    expect(ticketPageMark(workerOwned)).toBe("current-running");
  });
});

describe("a Paired stage", () => {
  const userOwned = ticketFacts({ stage: "needs_brief", stage_ownership: "user" });

  it("uses the same label in both lists", () => {
    expect(workspaceMark(userOwned)).toBe("Paired");
    expect(managerHeading(userOwned)).toBe("Paired");
    expect(ticketPageMark(userOwned)).toBe("current-assigned");
  });

  it("still yields to a proposal he has to approve", () => {
    const parked = ticketFacts({ stage_ownership: "user", ticket_status: "awaiting_approval" });
    expect(workspaceMark(parked)).toBe("Needs your approval");
  });
});
