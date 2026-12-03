import { describe, expect, it } from "vitest";
import { recapRequestComplete } from "../src/lib/hoverRecap";

describe("a requested recap", () => {
  it("keeps waiting for the old or cleared recap", () => {
    expect(recapRequestComplete("Old recap", "Old recap", false)).toBe(false);
    expect(recapRequestComplete("", "Old recap", true)).toBe(false);
  });
  it("finishes when a different recap arrives, even if the clear was not observed", () => {
    expect(recapRequestComplete("New recap", "Old recap", false)).toBe(true);
  });
  it("accepts the same text after the cleared recap was observed", () => {
    expect(recapRequestComplete("Old recap", "Old recap", true)).toBe(true);
  });
});
