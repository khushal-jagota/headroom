import { describe, expect, it } from "vite-plus/test";

import type { UsageAccountWindow } from "./usageAccounts.ts";
import { usageWindowGroups } from "./usageWindowGroups.ts";

function window(id: string, label: string, model_scope: string | null): UsageAccountWindow {
  return { id, kind: "seven_day", label, used_percent: 10, remaining_percent: 90, resets_at: null, model_scope };
}

describe("usage window groups", () => {
  it("puts unscoped windows first, keeps the server's order, and trims each model's ending", () => {
    const groups = usageWindowGroups([
      window("a", "5 hours · Gemini Pro", "Gemini Pro"),
      window("b", "5 hours", null),
      window("c", "7 days · Fable", "Fable"),
      window("d", "7 days · Gemini Pro", "Gemini Pro"),
      window("e", "7 days", null),
      window("f", "Weekly", "Fable"),
    ]);
    expect(groups.map(group => [group.model_scope, group.rows.map(row => [row.window.id, row.label])])).toEqual([
      [null, [["b", "5 hours"], ["e", "7 days"]]],
      ["Gemini Pro", [["a", "5 hours"], ["d", "7 days"]]],
      ["Fable", [["c", "7 days"], ["f", "Weekly"]]],
    ]);
  });
});
