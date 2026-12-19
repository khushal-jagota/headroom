// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync, readdirSync } from "node:fs";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

// A row that opens and closes content below it carries `disclosure-row`, and app.css alone
// lights it: under the pointer or keyboard focus, open or closed, never because it is open.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8") as string;
const files = (dir: string): string[] => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
  .flatMap((entry: { name: string; isDirectory(): boolean }) => entry.isDirectory() ? files(`${dir}${entry.name}/`) : [`${dir}${entry.name}`]);
const sources = files("../src/").filter((path) => /\.(svelte|css)$/.test(path));
const styles = (path: string) => path.endsWith(".svelte") ? [...read(path).matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join("\n") : read(path);
const sheets = [["../../assets/app.css", read("../../assets/app.css")], ...sources.map((path) => [path, styles(path)])];
const paints = (rule: Rule) => rule.nodes.some((node) => node.type === "decl" && /^(background(-color|-image)?|color)$/.test(node.prop));

// The classes that name a disclosure row in its own component's styles.
const rowClasses = new Set(["disclosure-row"]);
for (const path of sources.filter((path) => path.endsWith(".svelte")))
  for (const [, names] of read(path).matchAll(/class="([^"{]*\bdisclosure-row\b[^"{]*)"/g))
    for (const name of names.split(/\s+/)) rowClasses.add(name);
const OPEN = /\.(open|is-open|expanded)\b|\[aria-expanded=["']?true["']?\]|\[open\]/;
const namesRow = (selector: string) => [...(selector.split(/[\s>+~]+/).at(-1) ?? "").matchAll(/\.([\w-]+)/g)].some(([, name]) => rowClasses.has(name));

describe("disclosure rows", () => {
  it("light only under the pointer or keyboard focus, never because they are open", () => {
    const lit: string[] = [];
    postcss.parse(read("../../assets/app.css")).walkRules((rule: Rule) => {
      if (rule.selector.includes(".disclosure-row") && rule.nodes.some((node) => node.type === "decl" && node.prop === "background-color"))
        lit.push(rule.parent?.type === "atrule" ? `@media ${(rule.parent as unknown as { params: string }).params} ${rule.selector}` : rule.selector);
    });
    expect(lit).toEqual([
      "@media (hover: hover) :root .disclosure-row:hover",
      ":root .disclosure-row:is(:focus-visible, :has(> button:focus-visible))",
    ]);
    expect([...rowClasses]).toEqual(expect.arrayContaining(["page-line", "cv-item-row", "k-row", "c2-failed-line", "step-title", "group-toggle", "checklist-header"]));
    const resting: string[] = [];
    for (const [path, css] of sheets) postcss.parse(css).walkRules((rule: Rule) => {
      if (!paints(rule)) return;
      for (const selector of rule.selectors)
        if (OPEN.test(selector) && namesRow(selector) && !/:hover|:focus-visible/.test(selector)) resting.push(`${path}: ${selector}`);
    });
    expect(resting).toEqual([]);
  });
});
