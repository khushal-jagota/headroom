/** Which motion the app runs: today's, or the proposed spring engine. A demo switch only:
 *  `?motion=spring` or `?motion=today` in the address, else the last choice on this device. */
export type MotionMode = "today" | "spring";

function read(): MotionMode {
  if (typeof window === "undefined") return "today";
  const asked = new URLSearchParams(location.search).get("motion");
  if (asked === "spring" || asked === "today") return asked;
  try {
    return localStorage.getItem("panels.motion-mode") === "spring" ? "spring" : "today";
  } catch {
    return "today";
  }
}

export const motionMode: MotionMode = read();
export const springMotion = (): boolean => motionMode === "spring";

export function chooseMotionMode(mode: MotionMode): void {
  try { localStorage.setItem("panels.motion-mode", mode); } catch { /* the address still chooses */ }
  const url = new URL(location.href);
  url.searchParams.delete("motion");
  location.replace(url.toString());
}

if (typeof document !== "undefined") document.documentElement.dataset.motion = motionMode;

// The springs as CSS curves, for the moves CSS still runs (lib/motion/springs.ts, `cssSpring`).
import { SPRINGS, cssSpring } from "./springs";
import "./motion.css";
if (typeof document !== "undefined") {
  for (const [name, spring] of Object.entries(SPRINGS)) {
    const { easing, duration } = cssSpring(spring);
    document.documentElement.style.setProperty(`--spring-${name}-easing`, easing);
    document.documentElement.style.setProperty(`--spring-${name}-duration`, duration);
  }
}
