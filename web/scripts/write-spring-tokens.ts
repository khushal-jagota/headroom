/** Writes the springs into assets/tokens.css, between its springs markers.
 *  Run from the checkout root: node web/scripts/write-spring-tokens.ts */
import { readFileSync, writeFileSync } from "node:fs";
import { springTokens } from "../src/lib/motion/springs.ts";

export const TOKENS_PATH = new URL("../../assets/tokens.css", import.meta.url);
export const BEGIN = "  /* springs: begin (written by web/scripts/write-spring-tokens.ts) */";
export const END = "  /* springs: end */";

export function withSpringTokens(css: string): string {
  const start = css.indexOf(BEGIN);
  const end = css.indexOf(END);
  if (start < 0 || end < start) throw new Error("assets/tokens.css has no springs markers");
  return `${css.slice(0, start)}${BEGIN}\n${springTokens()}\n${css.slice(end)}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(TOKENS_PATH, withSpringTokens(readFileSync(TOKENS_PATH, "utf8")));
}
