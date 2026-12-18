import { afterEach, describe, expect, it, vi } from "vitest";
import { move } from "../src/lib/motion/engine";
import { SPRINGS, springState, springTokens } from "../src/lib/motion/springs";
// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8") as string;
const tokens = read("../../assets/tokens.css");
// Every file that can style or animate the app. The motion module is the one owner.
const sources: Record<string, string> = Object.fromEntries([
  ...Object.keys(import.meta.glob(["../src/**/*.{svelte,ts,css}", "!../src/**/*.test.ts", "!../src/lib/motion/**", "!../src/lib/stage/seams.ts"])),
  "../../assets/app.css",
].map((path) => [path, read(path)]));

afterEach(() => vi.unstubAllGlobals());

describe("the motion module", () => {
  // CSS moves read the springs from tokens.css. A copy that is not current puts CSS and the
  // engine on different springs, which is the drift the module exists to end.
  it("writes the springs into tokens.css exactly as springs.ts defines them", () => {
    const lines = tokens.split("\n");
    const begin = lines.findIndex((line) => line.includes("springs: begin"));
    const block = lines.slice(begin + 1, lines.findIndex((line) => line.includes("springs: end"))).join("\n");
    expect(begin).toBeGreaterThan(0);
    expect(block, "Run node web/scripts/write-spring-tokens.ts").toBe(springTokens());
  });

  // The promise of the engine: a move that turns around halfway starts from where the thing is,
  // at the speed it has, so it neither jumps nor stops dead.
  it("turns a move around from its place and its speed", () => {
    let time = 0;
    const plays: { frames: Keyframe[]; duration: number }[] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const node = { animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => {
      plays.push({ frames, duration: Number(options.duration) });
      return { finished: new Promise(() => undefined), cancel() {} };
    } } as unknown as Element;
    const y = (frame: Keyframe) => Number(/translate\([^,]+, ([-\d.e]+)px\)/.exec(String(frame.transform))![1]);

    move(node, { y: 100 }, "move", { from: { y: 0 } });
    time = 100;
    move(node, { y: 0 }, "move");

    // Where the first move stood at 100 ms, and how fast it went.
    const { d, v } = springState(SPRINGS.move, -100, 0, 0.1);
    const { frames, duration } = plays[1];
    const spacing = duration / (frames.length - 1) / 1000;
    const carried = (k: number) => springState(SPRINGS.move, 100 + d, v, k * spacing).d;
    const fromRest = (k: number) => springState(SPRINGS.move, 100 + d, 0, k * spacing).d;
    expect(y(frames[0])).toBeCloseTo(100 + d, 3);
    for (const k of [1, 6, 12]) {
      expect(y(frames[k])).toBeCloseTo(carried(k), 2);
      expect(Math.abs(y(frames[k]) - fromRest(k))).toBeGreaterThan(1);
    }
  });

  // Callers name a spring and never a timing. A duration or a curve written anywhere else is a
  // second owner of motion, so this refuses one. Loops (spinners, the caret) and the pulse are
  // not moves, and keep their own tokens. The pulse's curve lives with the pulse, in seams.ts.
  it("refuses a timing written outside the motion module", () => {
    const found: string[] = [];
    for (const [path, text] of Object.entries(sources)) {
      const where = path.replace(/^(\.\.\/)+/, "");
      const at = (index: number) => `${where}:${text.slice(0, index).split("\n").length}`;
      for (const match of text.matchAll(/cubic-bezier\(|from ["']svelte\/easing["']/g)) found.push(`${at(match.index)} writes a curve`);
      // A declaration can run over several lines, so it is read whole.
      for (const match of text.matchAll(/(transition|animation)(-duration|-delay|-timing-function)?\s*:[^;"}]*/g)) {
        const declaration = match[0];
        if (/infinite|--pulse-|--motion-loop/.test(declaration)) continue;
        if (/(^|[\s,:(])(?!(0m?s|1ms)\b)\d*\.?\d+m?s\b/.test(declaration.replace(/^[^:]*:/, " "))) found.push(`${at(match.index)} writes a duration`);
        if (/(^|[\s,])ease(-in|-out|-in-out)?\b/.test(declaration)) found.push(`${at(match.index)} writes a curve`);
      }
      // A script's own duration, as in `animate(frames, { duration: 300 })`.
      for (const match of text.matchAll(/(?<![-\w])duration\s*:\s*[1-9]/g)) found.push(`${at(match.index)} writes a duration`);
    }
    expect(found).toEqual([]);
  });
});
