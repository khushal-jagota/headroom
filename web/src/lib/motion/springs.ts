/** Panels' springs: the one place a move's pace and character are written.
 *
 * A spring has two numbers a person can judge. Duration is how long the move feels; bounce is
 * how much it overshoots (0 never overshoots). Content never bounces; only the frame does, a
 * little. SwiftUI's `Spring(duration:bounce:)` takes the same two numbers, so the iPhone can
 * share them as they are.
 *
 * CSS gets the springs as tokens (`--spring-*` in assets/tokens.css), written from this file by
 * `node web/scripts/write-spring-tokens.ts`. A test checks that the copy is current. */
export const SPRINGS = {
  /** A small change in place: a pill, an icon, a count, a menu, a row fading out. */
  state: { duration: 0.18, bounce: 0 },
  /** Content that moves or changes size: cards, rows, the composer, sheets, Review's cards. */
  move: { duration: 0.32, bounce: 0 },
  /** The frame around the work: the sidebar and its cards. The one place a little spring shows. */
  frame: { duration: 0.4, bounce: 0.12 },
  /** Colour across a large area: the gutter. Slow enough to read as a fade, never a cut. */
  colour: { duration: 0.5, bounce: 0 },
} as const;

export type SpringName = keyof typeof SPRINGS;

/** How long a thing that arrives in new space waits for that space to open, so it never lands on
 *  top of what is still moving out of its way: nearly half the move. */
export const MAKE_ROOM_MS = Math.round(SPRINGS.move.duration * 450);
export type Spring = { readonly duration: number; readonly bounce: number };

/** Where a spring released at displacement `d0` (from its target) with velocity `v0` (per
 *  second) stands after `t` seconds, and how fast it is going. Mass 1, stiffness (2π/duration)²,
 *  damping ratio 1 − bounce: Apple's definition of duration and bounce. */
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
  const b = (v0 + zeta * omega * d0) / wd;
  const e = Math.exp(-zeta * omega * t);
  const c = Math.cos(wd * t);
  const s = Math.sin(wd * t);
  const d = e * (d0 * c + b * s);
  return { d, v: -zeta * omega * d + e * (-d0 * wd * s + b * wd * c) };
}

/** Seconds until the spring is still: within `epsilon` of its target and barely moving. */
export function settleTime(spring: Spring, d0: number, v0: number, epsilon: number): number {
  const step = 1 / 240;
  const omega = (2 * Math.PI) / spring.duration;
  for (let t = step; t < 4; t += step) {
    const { d, v } = springState(spring, d0, v0, t);
    if (Math.abs(d) < epsilon && Math.abs(v) < epsilon * omega) return t;
  }
  return 4;
}

/** A spring from rest as a CSS `linear()` curve from 0 to 1, and the time it takes. CSS keeps a
 *  moving value's place when a transition turns around but starts the curve again, so CSS runs
 *  only moves that rarely turn around: hover, colour, the sidebar. */
export function cssSpring(spring: Spring): { easing: string; milliseconds: number } {
  const { total, at } = curve(spring);
  const count = Math.max(16, Math.round(total * 64));
  const points: string[] = [];
  for (let i = 0; i <= count; i += 1) points.push(at(i / count).toFixed(3).replace(/\.?0+$/, "") || "0");
  return { easing: `linear(${points.join(", ")})`, milliseconds: Math.round(total * 1000) };
}

/** A spring from rest as a progress function over its own duration, for a Svelte transition. */
export function springProgress(name: SpringName): { duration: number; easing: (t: number) => number } {
  const { total, at } = curve(SPRINGS[name]);
  return { duration: Math.round(total * 1000), easing: (t) => (t >= 1 ? 1 : at(t)) };
}

/** A spring from rest, from 0 to 1 over the time it takes to settle. The curve stops while the
 *  spring is still a hair short, so it is scaled to end on 1 exactly: a long move then lands
 *  where it is going instead of a pixel or two short and jumping the rest at the end. */
function curve(spring: Spring): { total: number; at: (t: number) => number } {
  const total = settleTime(spring, -1, 0, 0.002);
  const end = 1 + springState(spring, -1, 0, total).d;
  return { total, at: (t) => (1 + springState(spring, -1, 0, t * total).d) / end };
}

/** The tokens block in assets/tokens.css. Every spring with no bounce has the same shape, so
 *  CSS has one curve for them, `--spring-ease`, and a duration each. */
export function springTokens(): string {
  const lines = [];
  for (const [name, spring] of Object.entries(SPRINGS)) {
    const { easing, milliseconds } = cssSpring(spring);
    lines.push(`  --spring-${name}-duration: ${milliseconds}ms;`);
    if (spring.bounce !== 0) lines.push(`  --spring-${name}-easing: ${easing};`);
  }
  lines.push(`  --spring-make-room: ${MAKE_ROOM_MS}ms;`);
  lines.push(`  --spring-ease: ${cssSpring({ duration: 1, bounce: 0 }).easing};`);
  return lines.join("\n");
}
