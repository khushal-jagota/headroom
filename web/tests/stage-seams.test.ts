import { describe, expect, it } from "vitest";
import { projectSeamColour } from "../src/lib/stage/seams";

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
