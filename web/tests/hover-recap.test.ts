import { describe, expect, it } from "vitest";
import { recapRequestComplete } from "../src/lib/hoverRecap";

describe("a requested recap", () => {
  it("keeps waiting for the old or cleared recap", () => {
    expect(recapRequestComplete(100, 100)).toBe(false);
    expect(recapRequestComplete(null, 100)).toBe(false);
  });
  it("finishes on a newer recap even when its text is the same", () => {
    expect(recapRequestComplete(101, 100)).toBe(true);
  });
  it("finishes when the first recap arrives", () => {
    expect(recapRequestComplete(101, null)).toBe(true);
  });
});
