import { describe, expect, it } from "vitest";
import { prepareAgentText } from "../src/lib/markdown/agentText";
import { repairStreamingText } from "../src/lib/markdown/streamingText";
import { parseMarkdown } from "../src/lib/markdownPipeline";
import type { MarkdownTreeNode } from "../src/lib/markdown/contracts";
import { isManagedFile, resolveMarkdownHref, targetFromHref } from "../src/lib/filePreview";

/** The drawn blocks of agent text, as tag names with their text, after cleaning. */
function blocks(source: string): MarkdownTreeNode[] {
  return parseMarkdown(prepareAgentText(source)).children.filter((node) => node.type === "element");
}
/** A node's words, one line per line break. */
function text(node: MarkdownTreeNode): string {
  const words = (each: MarkdownTreeNode): string =>
    each.type === "text" ? each.value ?? "" : each.tagName === "br" ? "\n" : (each.children ?? []).map(words).join("");
  return words(node).replace(/\n+/g, "\n").trim();
}
function elements(node: MarkdownTreeNode, tag: string): MarkdownTreeNode[] {
  const found: MarkdownTreeNode[] = [];
  const walk = (each: MarkdownTreeNode) => {
    if (each.tagName === tag) found.push(each);
    (each.children ?? []).forEach(walk);
  };
  (node.children ?? []).forEach(walk);
  return found;
}

describe("line breaks in agent text", () => {
  it("starts a new paragraph after a sentence, and keeps any other line on its own row", () => {
    const drawn = blocks("Made: the Ticket. It finds the video.\nModel: Codex, high.\nFrames:\n/files/tickets/t_dr3z8y22/artifacts/a.png\n/files/tickets/t_dr3z8y22/artifacts/b.png");
    expect(drawn.map((node) => node.tagName)).toEqual(["p", "p", "p"]);
    expect(text(drawn[0])).toBe("Made: the Ticket. It finds the video.");
    expect(text(drawn[2]).split("\n")).toEqual(["Frames:", "/files/tickets/t_dr3z8y22/artifacts/a.png", "/files/tickets/t_dr3z8y22/artifacts/b.png"]);
  });

  it("keeps a line inside its numbered item, and a sentence's next line as its own paragraph there", () => {
    const [list] = blocks("1. \"Know your highs\": adapt it.\n   Route: a design Ticket.\n2. Opening, two parts:\n   a. Polaroids.");
    expect(list.tagName).toBe("ol");
    const items = elements(list, "li");
    expect(items).toHaveLength(2);
    expect(elements(items[0], "p").map(text)).toEqual(["\"Know your highs\": adapt it.", "Route: a design Ticket."]);
    expect(text(items[1])).toBe("Opening, two parts:\na. Polaroids.");
  });

  it("leaves code blocks and written hard breaks as they are", () => {
    const source = "Run:\n\n```\nnpm ci\nnpm test\n```\n\nLine one  \nline two";
    expect(prepareAgentText(source)).toBe(source);
  });
});

describe("lists in agent text", () => {
  it("keeps a list's start number and starts a list under a label whatever its number", () => {
    const drawn = blocks("After the paywall\n5. The kite is off-centre.\n6. The placeholder.\nIdeas\n8. Charts against episodes.");
    expect(drawn.map((node) => node.tagName)).toEqual(["p", "ol", "p", "ol"]);
    expect(drawn[1].properties?.start).toBe(5);
    expect(drawn[3].properties?.start).toBe(8);
  });

  it("nests bullets written right under a numbered item, so the numbers run on", () => {
    const drawn = blocks("1. New Ticket.\n- Recording.\n- Review.\n\n2. The old Ticket.\n\n3. Up the chain:\n- one;\n- two.");
    expect(drawn.map((node) => node.tagName)).toEqual(["ol"]);
    const items = (drawn[0].children ?? []).filter((node) => node.tagName === "li");
    expect(items).toHaveLength(3);
    expect(elements(items[0], "ul")).toHaveLength(1);
    expect(elements(items[2], "li").map(text)).toEqual(["one;", "two."]);
  });

  it("ends a list at a line back at the margin", () => {
    const drawn = blocks("1. Remove only the stop part.\n2. Or revert the whole commit.\nWhich?");
    expect(drawn.map((node) => node.tagName)).toEqual(["ol", "p"]);
    expect(text(drawn[1])).toBe("Which?");
  });
});

describe("links in agent text", () => {
  it("opens disk links and Ticket addresses through Panels, and links bare paths and Ticket ids", () => {
    const prepared = prepareAgentText([
      "Linking [design.html](file:///home/vps/Deployments/Panels/current/data/files/tickets/t_j9qwxwff/artifacts/design.html).",
      "Also [clip](file:///Users/someone/Library/Application%20Support/Panels/executor-typescript/artifacts/tickets/t_e33faqfu/artifacts/clip.mp4).",
      "Study: [How creators show apps](/tickets/t_3jx9ezjx), made as t_k8hwjfv9 and `t_f5u31k39`.",
      "Fixes are at the bottom: /files/tickets/t_d8pebrx5/artifacts/what-changes.html",
    ].join("\n\n"));
    expect(prepared).toContain("[design.html](/files/tickets/t_j9qwxwff/artifacts/design.html)");
    expect(prepared).toContain("[clip](/files/tickets/t_e33faqfu/artifacts/clip.mp4)");
    expect(prepared).toContain("[How creators show apps](#/workspace/t_3jx9ezjx)");
    expect(prepared).toContain("[t_k8hwjfv9](#/workspace/t_k8hwjfv9)");
    expect(prepared).toContain("[t_f5u31k39](#/workspace/t_f5u31k39)");
    expect(prepared).toContain("[/files/tickets/t_d8pebrx5/artifacts/what-changes.html](#/preview?");
  });

  it("makes a bare file path a plain link in its line, never a preview, whether the file is a picture or gone", () => {
    // The conversation turns a link into a preview when it names a managed file. A bare path
    // names the viewer instead, so it stays the link Markdown drew: the path as written.
    const paths = ["/files/tickets/t_dr3z8y22/artifacts/kite.png", "/files/tickets/t_dr3z8y22/artifacts/deleted-long-ago.mov"];
    const [paragraph] = blocks(`Frames:\n${paths.join("\n")}`);
    const links = elements(paragraph, "a");
    expect(links.map(text)).toEqual(paths);
    for (const [index, link] of links.entries()) {
      const href = String(link.properties?.href);
      expect(href).toMatch(/^#\/preview\?source=ticket&/);
      expect(href).toContain(encodeURIComponent(paths[index].split("/artifacts/")[1]));
      expect(isManagedFile(targetFromHref(resolveMarkdownHref(href)))).toBe(false);
    }
    // A link the agent wrote keeps today's preview.
    expect(prepareAgentText("[the kite](/files/tickets/t_dr3z8y22/artifacts/kite.png)")).toBe("[the kite](/files/tickets/t_dr3z8y22/artifacts/kite.png)");
  });

  it("reads a link to a file Panels cannot open as the file's name, and leaves ids inside paths and code alone", () => {
    const prepared = prepareAgentText("See [ChartEditor.swift](file:///Users/someone/repo/ChartEditor.swift) and `cat t_aaaaaaaa.log` in /tmp/t_bbbbbbbb/x.");
    expect(prepared).toBe("See `ChartEditor.swift` and `cat t_aaaaaaaa.log` in /tmp/t_bbbbbbbb/x.");
  });
});

describe("text still arriving", () => {
  it("closes what is open for now, so it reads as it will", () => {
    expect(repairStreamingText("- **Lost draft")).toBe("- **Lost draft**");
    expect(repairStreamingText("Run `npm")).toBe("Run `npm`");
    expect(repairStreamingText("Open [the design](/files/tick")).toBe("Open the design");
    expect(repairStreamingText("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 ")).toBe("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(repairStreamingText("```ts\nconst a = 1;")).toBe("```ts\nconst a = 1;\n```");
  });

  it("drops a bold mark with nothing in it yet, which would otherwise draw a rule", () => {
    expect(repairStreamingText("- **")).toBe("- ");
    expect(repairStreamingText("Done **well** now")).toBe("Done **well** now");
  });
});
