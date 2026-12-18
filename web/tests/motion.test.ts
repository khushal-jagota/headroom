import { afterEach, describe, expect, it, vi } from "vitest";
import { move } from "../src/lib/motion/engine";
import { closeDialog, openDialog } from "../src/lib/motion/presence";
import { fold } from "../src/lib/motion/fold";
import { SPRINGS, cssSpring, springProgress, springState, springTokens } from "../src/lib/motion/springs";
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
  // CSS uses the generated curves. SwiftUI takes the original duration and bounce directly.
  it("keeps the CSS and iPhone springs in sync with springs.ts", () => {
    const lines = tokens.split("\n");
    const begin = lines.findIndex((line) => line.includes("springs: begin"));
    const block = lines.slice(begin + 1, lines.findIndex((line) => line.includes("springs: end"))).join("\n");
    expect(begin).toBeGreaterThan(0);
    expect(block, "Run node web/scripts/write-spring-tokens.ts").toBe(springTokens());

    const swift = read("../../ios/Panels/Core/Theme/PanelsSpring.swift");
    const pairs = [...swift.matchAll(/^\s*static let (\w+) = PanelsSpring\(duration: ([\d.]+), bounce: ([\d.]+)\)$/gm)];
    expect(Object.fromEntries(pairs.map(([, name, duration, bounce]) =>
      [name, { duration: Number(duration), bounce: Number(bounce) }]))).toEqual(SPRINGS);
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

  // A dialog stays on screen while it leaves. Its buttons and Escape must not act again in that
  // time, or an update or a server move runs twice. Opened again, it takes input at once.
  it("takes no input while a dialog leaves, and takes it again when the dialog turns back", () => {
    vi.stubGlobal("document", { timeline: { currentTime: 0 } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const dialog = Object.assign(new EventTarget(), {
      open: true, inert: false,
      showModal() { this.open = true; }, close() { this.open = false; },
      animate: () => ({ finished: new Promise(() => undefined), cancel() {} }),
    }) as unknown as HTMLDialogElement;
    const escape = () => { const event = new Event("cancel", { cancelable: true }); dialog.dispatchEvent(event); return event; };

    void closeDialog(dialog);
    // A browser runs the guard's capture listener first at the target. Node's EventTarget keeps
    // the order of registration, so the dialog's own listener comes second here.
    const cancels: Event[] = [];
    dialog.addEventListener("cancel", (event) => cancels.push(event));
    expect(dialog.inert).toBe(true);
    expect(escape().defaultPrevented).toBe(true);
    expect(cancels).toHaveLength(0);

    openDialog(dialog);
    expect(dialog.inert).toBe(false);
    escape();
    expect(cancels).toHaveLength(1);
  });

  // A card opens to its content, but its rows can arrive after it opened, behind a placeholder.
  // A fold that measured only once stopped at the placeholder's height and then jumped (seen by
  // the owner on a Manager page's Needs your approval card).
  it("grows an opening fold on to rows that arrive while it opens", async () => {
    let time = 0;
    const plays: Keyframe[][] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
    const content = { scrollHeight: 116, offsetWidth: 400 };
    const node = { firstElementChild: content, animate: (frames: Keyframe[]) => {
      plays.push(frames);
      return { finished: new Promise(() => undefined), cancel() {} };
    } } as unknown as HTMLElement;
    const height = (frame: Keyframe) => parseFloat(String(frame.height));

    const action = fold(node, { open: false });
    await action.update({ open: true });
    time = 80;
    content.scrollHeight = 490;
    resized();

    const last = plays.at(-1)!;
    expect(height(last.at(-1)!)).toBeCloseTo(490, 0);
    // It goes on from where the opening move stood, not from the top or from the placeholder.
    expect(height(last[0])).toBeGreaterThan(0);
    expect(height(last[0])).toBeLessThan(116);
  });

  // Callers name a spring and never a timing. A duration or a curve written anywhere else is a
  // second owner of motion, so this refuses one. Loops (spinners, the caret) and the pulse are
  // not moves, and keep their own tokens. The pulse's curve lives with the pulse, in seams.ts.
  // A fixed-length curve stops while its spring is still a hair short. Unscaled, a long move,
  // such as the conversation opening 770 px, jumped the last 1.5 px on its final frame.
  it("ends every curve on its target, so a long move lands without a jump", () => {
    for (const name of Object.keys(SPRINGS) as (keyof typeof SPRINGS)[]) {
      expect(Math.abs(springProgress(name).easing(1 - 1e-9) - 1), name).toBeLessThan(1e-6);
      const points = cssSpring(SPRINGS[name]).easing.slice("linear(".length, -1).split(", ").map(Number);
      expect(Math.abs(points.at(-2)! - 1), name).toBeLessThan(0.002);
    }
  });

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
