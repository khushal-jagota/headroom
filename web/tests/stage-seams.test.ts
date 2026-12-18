import { describe, expect, it } from "vitest";
import { projectSeamColour, reviewCardPulses, seamColourOf, SEAM_CHIEF } from "../src/lib/stage/seams";

describe("a project's seam colour", () => {
  // Distinct risk: the colour comes from the order projects were made. Sorting by anything
  // else (a name, a rename, the list's own order) would move every project's colour when one
  // is added or renamed, and nothing else on screen would show it.
  it("follows creation order, ties by id, never moves when a project is added, and repeats past seven", () => {
    const projects = Array.from({ length: 8 }, (_, index) => ({ id: `project_${String.fromCharCode(104 - index)}`, created_at: 100 + index }));
    const before = projects.map((project) => projectSeamColour(project.id, projects));
    expect(before.slice(0, 7)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `var(--seam-project-${n})`));
    expect(before[7]).toBe("var(--seam-project-1)");

    const added = [{ id: "project_a", created_at: 999 }, ...projects];
    expect(projects.map((project) => projectSeamColour(project.id, added))).toEqual(before);

    const tied = [{ id: "b", created_at: 0 }, { id: "a", created_at: 0 }];
    expect(projectSeamColour("a", tied)).toBe("var(--seam-project-1)");
    expect(projectSeamColour("unknown", tied)).toBeNull();
  });
});

describe("the seams of a Ticket or a Review card", () => {
  // Distinct risk: a thing with no project once left the ground plain, and Review once pulsed blue
  // on its first card. Both rules are pure, so this layer proves them without a browser.
  it("take the project's colour, the Chief's yellow with no project, and wait while colours load", () => {
    const projects = [{ id: "project_a", created_at: 1 }, { id: "project_b", created_at: 2 }];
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
