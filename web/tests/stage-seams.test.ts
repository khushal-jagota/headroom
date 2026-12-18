import { describe, expect, it } from "vitest";
import { reviewCardPulses, seamColourOf, SEAM_CHIEF } from "../src/lib/stage/seams";

describe("the seams of a Ticket or a Review card", () => {
  // Distinct risk: a thing with no project once left the ground plain, and Review once pulsed blue
  // on its first card. Both rules are pure, so this layer proves them without a browser.
  it("take the project's colour, the Chief's yellow with no project, and wait while colours load", () => {
    const projects = [{ id: "project_a", colour: 1 }, { id: "project_b", colour: 2 }];
    expect(seamColourOf("project_b", projects)).toBe("var(--seam-project-2)");
    expect(seamColourOf(null, projects)).toBe(SEAM_CHIEF);
    expect(seamColourOf(null, undefined)).toBe(SEAM_CHIEF);
    expect(seamColourOf("project_a", undefined)).toBeNull();
  });

  it("pulse only when a card lands after another card", () => {
    expect(reviewCardPulses("ticket:t1", "message:c2")).toBe(true);
    // The first card after Review's base page, or one reached from another page.
    expect(reviewCardPulses(null, "ticket:t1")).toBe(false);
    // Back to the base page, and the same card again.
    expect(reviewCardPulses("ticket:t1", null)).toBe(false);
    expect(reviewCardPulses("ticket:t1", "ticket:t1")).toBe(false);
  });
});
