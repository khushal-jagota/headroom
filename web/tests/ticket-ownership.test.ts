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
describe("an agent Stage", () => {
  // Thirteen of the fourteen shipped Worker types declare the Brief an agent stage, so
  // this is what an ordinary agent Ticket looks like while a worker writes its Brief.
  const agentStage = ticketFacts({ stage: "needs_brief" });

  it("is never named as the owner's work", () => {
    expect(workspaceHeading(agentStage)).not.toBe("Yours");
    expect(managerHeading(agentStage)).not.toBe("Yours");
    expect(ticketPageMark(agentStage)).not.toBe("current-assigned");
  });

  it("reads as its Worker's instead", () => {
    expect(workspaceHeading(agentStage)).toBe("Agent owned");
    expect(ticketPageMark(agentStage)).toBe("current-running");
  });
});

describe("a paired Stage", () => {
  const pairedStage = ticketFacts({ stage: "needs_brief", stage_ownership: "paired" });

  it("reads as his on every screen that says so", () => {
    expect(workspaceHeading(pairedStage)).toBe("Yours");
    expect(managerHeading(pairedStage)).toBe("Yours");
    expect(ticketPageMark(pairedStage)).toBe("current-assigned");
  });

  it("still yields to a proposal he has to approve", () => {
    const parked = ticketFacts({ stage_ownership: "paired", ticket_status: "awaiting_approval" });
    expect(workspaceHeading(parked)).toBe("Needs your approval");
  });
});
