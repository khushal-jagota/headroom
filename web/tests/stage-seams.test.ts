import { describe, expect, it } from "vitest";
import { CHIEF_COLOUR, REVIEW_COLOUR, reviewCardLanded, seamColourOf, seamTarget } from "../src/lib/stage/seams";

describe("the seams of a Ticket or a Review card", () => {
  // Distinct risk: a thing with no project once left the ground plain, and Review once pulsed blue
  // on its first card. Both rules are pure, so this layer proves them without a browser.
  it("take the project's colour, the Chief's gold with no project, and wait while colours load", () => {
    const projects = [{ id: "project_a", colour: 1 }, { id: "project_b", colour: 2 }];
    expect(seamColourOf("project_b", projects)).toBe("colour-2");
    expect(seamColourOf(null, projects)).toBe(CHIEF_COLOUR);
    expect(seamColourOf(null, undefined)).toBe(CHIEF_COLOUR);
    expect(seamColourOf("project_a", undefined)).toBeNull();
  });

  it("pulse only when a card lands after another card, in its colour", () => {
    const card = (key: string, colour: string | null = "colour-1") => ({ card: key, colour });
    expect(reviewCardLanded(card("ticket:t1"), card("message:c2", "colour-2"))).toBe("colour-2");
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
  // and jumped on arrival from another page. Every intent now resolves to one step of one colour
  // that the one crossfade moves to: a place and a card at their deep step, and Review's final
  // page at Review's lit step while new cards wait and its deep step when nothing is new.
  it("is Review's view while there is one, else the place's", () => {
    expect(seamTarget("colour-3", null)).toEqual({ colour: "colour-3", step: "deep" });
    expect(seamTarget(null, null)).toEqual({ colour: null, step: "deep" });
    expect(seamTarget(REVIEW_COLOUR, { final: "quiet" })).toEqual({ colour: REVIEW_COLOUR, step: "deep" });
    expect(seamTarget(REVIEW_COLOUR, { final: "new" })).toEqual({ colour: REVIEW_COLOUR, step: "lit" });
    expect(seamTarget(REVIEW_COLOUR, { card: "ticket:t1", colour: "colour-4" })).toEqual({ colour: "colour-4", step: "deep" });
    // A card whose colour is not known yet keeps the colour on screen.
    expect(seamTarget(REVIEW_COLOUR, { card: "ticket:t1", colour: null })).toBeNull();
  });
});
