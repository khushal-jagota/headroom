import { describe, expect, it } from "vitest";
import { parseUsageSelection } from "../src/lib/usageAddress";
import { settingsHref } from "../src/lib/settings/address";

describe("reloadable Usage tabs", () => {
  it("opens Limits by default and gives each tab an explicit address", () => {
    expect(parseUsageSelection([])).toEqual({ tab: "limits" });
    for (const tab of ["tokens", "cost", "limits"] as const) {
      expect(settingsHref("usage", tab)).toBe(`#/settings/usage/${tab}`);
      expect(parseUsageSelection([tab])).toEqual({ tab });
    }
  });

  it.each([
    ["unknown"], ["tokens", "detail"], ["limits", "config"], ["config"], ["config", "workers", "coding"]
  ])("leaves an unsupported Usage address explicit: %j", (...segments) => {
    expect(parseUsageSelection(segments)).toBeNull();
  });
});
