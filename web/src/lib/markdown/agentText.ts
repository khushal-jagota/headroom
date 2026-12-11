/** Agent text in the conversation, read the way its writer meant it.
 *
 * Agents write chat messages, not documents. They put one thing on each line, number a list
 * from where the last one stopped, put bullets right under a numbered item, and end a list with
 * a line at the margin. Strict Markdown reads each of those differently. These steps rewrite
 * the source, before it is parsed, so that it reads as written. They run only for an agent's
 * words in the conversation: a person's own messages, pages and artifacts keep strict Markdown.
 *
 * The steps, in order:
 *  1. Lists: a numbered line under a line of text starts a list, whatever its number; a bullet
 *     right under a numbered item nests under it; a line at the margin after a list ends it.
 *  2. Links: a link to a file in a Ticket's folder on disk, or to a Ticket's address, opens it
 *     through Panels; a link to a file Panels cannot open reads as the file's name; a bare
 *     file path and a Ticket id become links.
 *  3. Line breaks: after a sentence ends, a new line starts a new paragraph; otherwise it stays
 *     a line break.
 *
 * The rendered DOM then gets `presentAgentText`, which marks what only the drawing needs. */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { isManagedFile, previewHashHref, targetFromHref } from "../filePreview";

type Node = {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  position?: { start: { offset?: number; column: number }; end: { offset?: number } };
};

type Edit = { start: number; end: number; value: string };

const parser = unified().use(remarkParse).use(remarkGfm);

function parse(source: string): Node {
  return parser.parse(source) as unknown as Node;
}

/** Each node with the nodes above it, outermost first. Return false to skip a node's children. */
function walk(node: Node, visit: (node: Node, ancestors: readonly Node[]) => boolean | void, ancestors: Node[] = []): void {
  if (visit(node, ancestors) === false) return;
  ancestors.push(node);
  for (const child of node.children ?? []) walk(child, visit, ancestors);
  ancestors.pop();
}

function applyEdits(source: string, edits: Edit[]): string {
  let out = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.value + out.slice(edit.end);
  return out;
}

const FENCE = /^ {0,3}(```|~~~)/;
const NUMBERED = /^( {0,3})(\d{1,9}[.)])([ \t]+)/;
const BULLET = /^ {0,3}[-*+][ \t]/;

/** Step 1: lists as the writer laid them out. */
export function listsAsWritten(source: string): string {
  const out: string[] = [];
  let fenced = false;
  /** The text column of the numbered item the lines above belong to, until a blank line. */
  let item: number | null = null;
  let inList = false;
  for (const line of source.split("\n")) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      out.push(line);
      if (fenced) { item = null; inList = false; }
      continue;
    }
    if (fenced) { out.push(line); continue; }
    const previous = out[out.length - 1];
    if (line.trim() === "") { item = null; inList = false; out.push(line); continue; }
    const numbered = NUMBERED.exec(line);
    const bullet = BULLET.test(line);
    // A bullet written right under a numbered item belongs to that item.
    if (bullet && item !== null) { out.push(" ".repeat(item) + line.trimStart()); continue; }
    if (numbered) {
      // Strict Markdown lets only a list that starts at 1 interrupt a paragraph.
      const startsAtOne = /^1[.)]$/.test(numbered[2]);
      if (!startsAtOne && !inList && previous !== undefined && previous.trim() !== "" && !/^ {0,3}(#|>|\|)/.test(previous)) out.push("");
      item = numbered[1].length + numbered[2].length + numbered[3].length;
      inList = true;
      out.push(line);
      continue;
    }
    if (bullet) { item = null; inList = true; out.push(line); continue; }
    // A line of text at the margin right under a list item ends the list.
    if (inList && !/^[ \t]/.test(line)) { out.push(""); item = null; inList = false; }
    out.push(line);
  }
  return out.join("\n");
}

const TICKET_ID = /^t_[a-z0-9]{8}$/;
const TICKET_IDS = /(?<![\w/#-])t_[a-z0-9]{8}(?![\w/-])/g;
/** A file in a Ticket's, a manager's or the Chief's folder, as a path on the server's disk or on
 *  a Mac executor's, with or without file://. The capture is its path under /files/. */
const DISK_FILE = /^(?:file:\/\/)?\/(?:[^\s)]*?\/)?(?:data\/files|Panels\/[^/\s)]+\/artifacts)\/((?:tickets\/t_[a-z0-9]{8}\/artifacts|managers\/[^/\s)]+\/artifacts|chief)\/[^\s)]+)$/;
const TICKET_ADDRESS = /^\/tickets\/(t_[a-z0-9]{8})\/?$/;
const BARE_FILE = /(?<![\w/\]("`<])\/files\/(?:tickets|managers|chief)\/[^\s)<>`]*[^\s)<>`.,;:!?'"]/g;

export function ticketAddress(id: string): string {
  return `#/workspace/${id}`;
}

/** A bare file path opens the file in Panels' viewer. The link names the viewer, not the
 *  file, so the conversation leaves it a plain link in its line: a preview card for each
 *  path would fill old messages, whose files are often gone, with cards. */
function bareFileHref(path: string): string | null {
  try {
    const target = targetFromHref(path);
    return isManagedFile(target) ? previewHashHref(target) : null;
  } catch {
    return null;
  }
}

/** Step 2: links that open what they name. */
export function linksThroughPanels(source: string): string {
  const edits: Edit[] = [];
  walk(parse(source), (node, ancestors) => {
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "link" || node.type === "image") {
      const url = node.url ?? "";
      const disk = DISK_FILE.exec(url);
      const ticket = TICKET_ADDRESS.exec(url);
      const token = source.slice(start, end);
      const open = token.lastIndexOf("](");
      if ((disk || ticket) && open >= 0 && token.endsWith(")")) {
        edits.push({ start: start + open + 2, end: end - 1, value: disk ? `/files/${disk[1]}` : ticketAddress(ticket![1]) });
      } else if (node.type === "link" && /^file:/i.test(url)) {
        // Panels cannot open a file on another computer. Its name reads as a name, not as a link.
        const words = (node.children ?? []).map((child) => child.value ?? "").join("").replace(/`/g, "");
        if (words) edits.push({ start, end, value: "`" + words + "`" });
      }
      return false;
    }
    if (node.type === "inlineCode" && TICKET_ID.test(node.value ?? "") && !ancestors.some((a) => a.type === "link")) {
      edits.push({ start, end, value: `[${node.value}](${ticketAddress(node.value!)})` });
      return;
    }
    if (node.type !== "text" || ancestors.some((a) => a.type === "link" || a.type === "linkReference")) return;
    const raw = source.slice(start, end);
    // A text node's source is its value only when nothing in it was escaped.
    if (raw !== node.value) return;
    const taken: [number, number][] = [];
    for (const match of raw.matchAll(BARE_FILE)) {
      const at = match.index ?? 0;
      taken.push([at, at + match[0].length]);
      const href = bareFileHref(match[0]);
      if (href) edits.push({ start: start + at, end: start + at + match[0].length, value: `[${match[0]}](${href})` });
    }
    for (const match of raw.matchAll(TICKET_IDS)) {
      const at = match.index ?? 0;
      if (taken.some(([from, to]) => at >= from && at < to)) continue;
      edits.push({ start: start + at, end: start + at + match[0].length, value: `[${match[0]}](${ticketAddress(match[0])})` });
    }
  });
  return applyEdits(source, edits);
}

/** Punctuation that ends a sentence, with any closing quote, bracket or mark after it. */
const SENTENCE_END = /[.!?]["'”’)\]*_`]*[ \t]*$/;

/** Step 3: a single line break is kept. */
export function lineBreaksKept(source: string): string {
  const edits: Edit[] = [];
  walk(parse(source), (node, ancestors) => {
    if (node.type !== "text" || node.value?.includes("\n") !== true) return;
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const parent = ancestors[ancestors.length - 1];
    // Only a line of a paragraph can start a new paragraph; inside a link or emphasis it stays a line break.
    const canSplit = parent?.type === "paragraph";
    const item = [...ancestors].reverse().find((a) => a.type === "listItem");
    const quoted = ancestors.some((a) => a.type === "blockquote");
    for (let at = start; at < end; at++) {
      if (source[at] !== "\n") continue;
      const before = source.slice(0, at);
      // Already a hard break, written with a backslash or two spaces.
      if (/(\\| {2,})$/.test(before)) continue;
      const trimmed = before.replace(/[ \t]+$/, "");
      const cut = trimmed.length;
      if (canSplit && SENTENCE_END.test(before)) {
        // A blank line that keeps the next line inside its list item or quotation.
        const next = source.slice(at + 1).split("\n", 1)[0];
        const prefix = quoted
          ? (/^[ \t>]*/.exec(next)?.[0] ?? "").replace(/[ \t]+$/, "")
          : item ? " ".repeat(Math.max(0, (item.children?.[0]?.position?.start.column ?? 1) - 1)) : "";
        edits.push({ start: cut, end: at, value: "\n" + prefix });
      } else {
        edits.push({ start: cut, end: at, value: "\\" });
      }
    }
  });
  return applyEdits(source, edits);
}

/** Agent text in the conversation, rewritten to read as its writer laid it out. */
export function prepareAgentText(source: string): string {
  return lineBreaksKept(linksThroughPanels(listsAsWritten(source)));
}

/** A table cell this short keeps its words on one line ("about 6.5 s" never leaves "s" alone). */
const SHORT_CELL = 16;
const OPENING = /[(\[“"‘']$/;

/** What only the drawing of agent text needs, marked on the rendered DOM. */
export function presentAgentText(root: HTMLElement): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href^="#/workspace/t_"]')) {
    const id = link.getAttribute("href")!.slice("#/workspace/".length);
    if (link.textContent === id) link.classList.add("cv-ticket-ref");
  }
  for (const cell of root.querySelectorAll<HTMLElement>("td, th")) {
    if ((cell.textContent ?? "").trim().length <= SHORT_CELL) cell.classList.add("cv-cell-short");
  }
  for (const code of root.querySelectorAll<HTMLElement>(":not(pre) > code")) {
    const before = code.previousSibling;
    if (before?.nodeType === Node.TEXT_NODE && OPENING.test(before.textContent ?? "")) code.classList.add("cv-code-after-punctuation");
  }
}
