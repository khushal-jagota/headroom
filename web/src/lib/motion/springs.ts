/** Panels' springs: the one place a move's pace and character are written.
 *
 * A spring has two numbers a person can judge. Duration is how long the move feels; bounce is
 * how much it overshoots (0 never overshoots). Content never bounces; only the frame may.
 * The same two numbers drive the web, the desktop app and the iPhone (SwiftUI's
 * `Spring(duration:bounce:)` takes them as they are). */
export const SPRINGS = {
  /** A small change of state in place: a pill, an icon, a count, a page settling in. */
  state: { duration: 0.18, bounce: 0 },
  /** Content that moves or changes size: cards, rows, the composer, sheets, Review's cards. */
  move: { duration: 0.32, bounce: 0 },
  /** The frame around the work: the sidebar and its cards. The one place a little spring shows. */
  frame: { duration: 0.4, bounce: 0.12 },
  /** Colour across a large area: the gutter. Slow enough to read as a fade, never a cut. */
  colour: { duration: 0.5, bounce: 0 },
} as const;

export type SpringName = keyof typeof SPRINGS;
export type Spring = { duration: number; bounce: number };

/** Where a spring released at displacement `d0` (from its target) with velocity `v0` stands
 *  after `t` seconds, and how fast it is going. Mass 1; stiffness (2π/duration)²; damping ratio
 *  1 − bounce, as Apple defines duration and bounce. */
export function springState(spring: Spring, d0: number, v0: number, t: number): { d: number; v: number } {
  const omega = (2 * Math.PI) / spring.duration;
  const zeta = Math.min(1, Math.max(0, 1 - spring.bounce));
  if (t <= 0) return { d: d0, v: v0 };
  if (zeta >= 1) {
    const b = v0 + omega * d0;
    const e = Math.exp(-omega * t);
    return { d: e * (d0 + b * t), v: e * (b - omega * (d0 + b * t)) };
  }
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const a = d0;
  const b = (v0 + zeta * omega * d0) / wd;
  const e = Math.exp(-zeta * omega * t);
  const c = Math.cos(wd * t);
  const s = Math.sin(wd * t);
  const d = e * (a * c + b * s);
  return { d, v: -zeta * omega * d + e * (-a * wd * s + b * wd * c) };
}

/** How long until the spring is still: within `epsilon` of its target and barely moving. */
export function settleTime(spring: Spring, d0: number, v0: number, epsilon: number): number {
  const step = 1 / 120;
  for (let t = step; t < 4; t += step) {
    const { d, v } = springState(spring, d0, v0, t);
    if (Math.abs(d) < epsilon && Math.abs(v) < epsilon * 8) return t;
  }
  return 4;
}

/** The same spring as a CSS `linear()` curve from 0 to 1 and its settle time, for the moves
 *  CSS still runs (hover, colour). A CSS transition keeps its place when it turns around but
 *  starts its curve again, so only moves that are rarely interrupted use this form. */
export function cssSpring(spring: Spring): { easing: string; duration: string } {
  const total = settleTime(spring, -1, 0, 0.001);
  const points: string[] = [];
  const count = Math.max(12, Math.round(total * 60));
  for (let i = 0; i <= count; i += 1) {
    const t = (i / count) * total;
    points.push((1 + springState(spring, -1, 0, t).d).toFixed(4));
  }
  points[points.length - 1] = "1";
  return { easing: `linear(${points.join(", ")})`, duration: `${Math.round(total * 1000)}ms` };
}
