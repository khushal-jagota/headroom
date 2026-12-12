import { expect, it } from "vitest";
import { newestArtifactTotal, ticketPageArtifactItems } from "../src/lib/artifactStrip";
import { resolveMarkdownHref, targetFromHref, targetFromPreviewHref, previewHashHref, managerFileHref, resolvePreview } from "../src/lib/filePreview";
import type { ManagerArtifact } from "../src/lib/types";

it("lists unlinked managed artifacts, folds folders and deduplicates linked targets at every depth", () => {
  const entries: ManagerArtifact[] = [
    {name:"site",opens:"artifacts/site/index.html",modified_at:1,children:[]},
    {name:"notes",opens:null,modified_at:1,children:[{name:"unlinked.md",opens:"artifacts/notes/unlinked.md",modified_at:1,children:[]}]}
  ];
  const items = ticketPageArtifactItems("t_owner",entries,["plan"],{plan:
    "[site](/files/tickets/t_owner/artifacts/site/index.html) [note](/files/tickets/t_owner/artifacts/notes/unlinked.md) [other](/files/tickets/t_other/artifacts/result.html) [item](/files/managers/si_parent/artifacts/brief.md)"},null);
  expect(items.map((item)=>item.label)).toEqual(["site","notes","result","brief"]);
  expect(items[0].target).toEqual({kind:"ticket-file",ticketId:"t_owner",path:"artifacts/site/index.html"});
  expect(items[1].children[0].target).toEqual({kind:"ticket-file",ticketId:"t_owner",path:"artifacts/notes/unlinked.md"});
  expect(items.at(-1)?.target?.kind).toBe("manager-file");
});

it("keeps legacy linked managed artifacts when optional canonical listing is absent", () => {
  const items = ticketPageArtifactItems("t_owner",undefined,["plan"],{plan:"[old](/files/tickets/t_owner/old.md)"},null);
  expect(items).toHaveLength(1);
  expect(items[0].path).toBe("old.md");
});

it("decodes retained Manager file addresses and emits the same canonical target", () => {
  const expected = {kind:"manager-file",managerId:"si_existing",path:"artifacts/plan.md"} as const;
  expect(targetFromHref("/files/sprint-items/si_existing/artifacts/plan.md")).toEqual(expected);
  expect(targetFromPreviewHref("#/preview?source=sprint-item&item=si_existing&path=artifacts%2Fplan.md")).toEqual(expected);
  expect(targetFromPreviewHref("#/preview?source=manager&manager=si_existing&path=artifacts%2Fplan.md")).toEqual(expected);
  expect(managerFileHref(expected)).toBe("/files/managers/si_existing/artifacts/plan.md");
  expect(targetFromHref("/files/managers/m_replaced/artifacts/plan.md")).toEqual({...expected,managerId:"m_replaced"});
  expect(previewHashHref(expected)).toBe("#/preview?source=manager&manager=si_existing&path=artifacts%2Fplan.md");
});


it("resolves Markdown siblings and parent links before managed preview classification", () => {
  const base = "/files/tickets/t_owner/artifacts/notes/consequences.md";
  for (const [href, path, kind] of [
    ["implementation-evidence.md", "artifacts/notes/implementation-evidence.md", "markdown"],
    ["merge-result.json", "artifacts/notes/merge-result.json", "download"],
    ["../field%20guide.md", "artifacts/field guide.md", "markdown"]
  ]) {
    const target = targetFromHref(resolveMarkdownHref(href, base));
    expect(target).toEqual({kind:"ticket-file",ticketId:"t_owner",path});
    expect(resolvePreview(target).kind).toBe(kind);
  }
  expect(resolveMarkdownHref("note.md", "/files/tickets/t_other/artifacts/source.md"))
    .toContain("/files/tickets/t_other/artifacts/note.md");
});

it("keeps existing links and anchors unchanged without a relative document destination", () => {
  const base = "/files/tickets/t_owner/artifacts/source.md";
  for (const href of ["#detail", "/files/tickets/t_other/note.md", "https://example.test/note.md", "//example.test/note.md", "mailto:a@example.test"]) {
    expect(resolveMarkdownHref(href, base)).toBe(href);
  }
  expect(resolveMarkdownHref("note.md")).toBe("note.md");
  expect(targetFromHref(resolveMarkdownHref("..%252fsecret.md", base)).kind).toBe("external-link");
});

// Distinct risk: the Artifacts heading kept a summary of 0 from before the band opened,
// while the opened list showed the new file. Nothing else covers the heading's number.
it("heads the Artifacts band with the newest of its summary and list totals", () => {
  const summaryBeforeOpen = { total: 0, readAtMs: 100 };
  const listAfterOpen = { total: 1, readAtMs: 200 };
  expect(newestArtifactTotal(summaryBeforeOpen, null)).toBe(0);
  expect(newestArtifactTotal(summaryBeforeOpen, listAfterOpen)).toBe(1);
  expect(newestArtifactTotal({ total: 2, readAtMs: 300 }, listAfterOpen)).toBe(2);
  expect(newestArtifactTotal(null, null)).toBeNull();
});
