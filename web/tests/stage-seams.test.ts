import { describe, expect, it } from "vitest";
import { reviewCardLanded, seamColourOf, seamTarget, SEAM_CHIEF, SEAM_REVIEW } from "../src/lib/stage/seams";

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

  it("pulse only when a card lands after another card, in its colour", () => {
    const card = (key: string, colour: string | null = "var(--seam-project-1)") => ({ card: key, colour });
    expect(reviewCardLanded(card("ticket:t1"), card("message:c2", "var(--seam-project-2)"))).toBe("var(--seam-project-2)");
    // The first card after Review's final page, or one reached from another page.
    expect(reviewCardLanded({ final: "quiet" }, card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(null, card("ticket:t1"))).toBeNull();
    // Back to the final page, the same card again, and its colour arriving late.
    expect(reviewCardLanded(card("ticket:t1"), { final: "new" })).toBeNull();
    expect(reviewCardLanded(card("ticket:t1"), card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(card("ticket:t1", null), card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(card("ticket:t1"), card("ticket:t2", null))).toBeNull();
  });
});

describe("the one colour the seams settle on", () => {
  // Distinct risk: the final page's blue once came in through its own layer and its own timing,
  // and jumped on arrival from another page. Every intent now resolves to one colour and strength
  // that the one crossfade moves to.
  it("is Review's view while there is one, else the place's", () => {
    expect(seamTarget("var(--seam-project-3)", null)).toEqual({ colour: "var(--seam-project-3)", mix: "--seam-tint" });
    expect(seamTarget(null, null)).toEqual({ colour: null, mix: "--seam-tint" });
    expect(seamTarget(SEAM_REVIEW, { final: "quiet" })).toEqual({ colour: SEAM_REVIEW, mix: "--seam-final-idle" });
    expect(seamTarget(SEAM_REVIEW, { final: "new" })).toEqual({ colour: SEAM_REVIEW, mix: "--seam-final-new" });
    expect(seamTarget(SEAM_REVIEW, { card: "ticket:t1", colour: "var(--seam-project-4)" })).toEqual({ colour: "var(--seam-project-4)", mix: "--seam-tint" });
    // A card whose colour is not known yet keeps the colour on screen.
    expect(seamTarget(SEAM_REVIEW, { card: "ticket:t1", colour: null })).toBeNull();
  });
});
