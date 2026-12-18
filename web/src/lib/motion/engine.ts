/** Panels' motion engine: every move runs on a spring from `springs.ts`, owned here.
 *
 * A caller says where an element should be (`move(node, { y: 0, opacity: 1 }, "move")`) and
 * never how long or on which curve. The engine keeps, for every element, each moving value as a
 * spring that it can solve exactly at any instant. A new `move` on an element that is still
 * moving starts from where the element is and how fast it is going, so a move can turn around
 * halfway without a jump or a sudden stop.
 *
 * The motion itself is handed to the browser as Web Animations keyframes sampled at 120 a second.
 * Transform and opacity then run on the compositor, at the display's own rate, even while the
 * page is busy. Height and width run on the main thread, as any layout change must. */
import { SPRINGS, cssSpring, settleTime, springState, type Spring, type SpringName } from "./springs";

/** x and y move in px, scale is a factor, opacity 0..1, height and width in px. */
export type MotionValues = Partial<Record<"x" | "y" | "scale" | "opacity" | "height" | "width", number>>;
type Property = keyof MotionValues;

export type MoveOptions = {
  /** Where to start when the element is not already moving. A FLIP passes its offset here. */
  from?: MotionValues;
  /** Wait this long (ms) before starting, e.g. to make room before a row fades in. */
  delay?: number;
  /** Keep the end state after the move (e.g. opacity 0 until the caller removes the node).
   *  Otherwise the element goes back to its own CSS once it rests. */
  hold?: boolean;
  /** A pseudo-element of the node, such as "::backdrop". */
  pseudoElement?: string;
};

type Channel = { from: number; v0: number; target: number; start: number; delay: number; spring: Spring; end: number; hold: boolean };
type Track = { channels: Map<Property, Channel>; animation: Animation | null; waiting: (() => void)[] };

const tracks = new WeakMap<Element, Map<string, Track>>();
const REST: Record<string, number> = { x: 0, y: 0, scale: 1, opacity: 1 };
const FRAME_MS = 1000 / 120;

function epsilon(property: Property): number {
  return property === "opacity" || property === "scale" ? 0.002 : 0.2;
}

/** The time every sample is taken at: the frame the browser is drawing. */
function now(): number {
  const time = typeof document === "undefined" ? null : document.timeline?.currentTime;
  return typeof time === "number" ? time : performance.now();
}

function reduced(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function sample(channel: Channel, at: number): { value: number; velocity: number } {
  const t = (at - channel.start - channel.delay) / 1000;
  if (t < 0) return { value: channel.from, velocity: 0 };
  if (at >= channel.end) return { value: channel.target, velocity: 0 };
  const { d, v } = springState(channel.spring, channel.from - channel.target, channel.v0, t);
  return { value: channel.target + d, velocity: v };
}

function keyframe(values: Map<Property, number>): Keyframe {
  const frame: Keyframe = {};
  const transform: string[] = [];
  if (values.has("x") || values.has("y")) transform.push(`translate(${values.get("x") ?? 0}px, ${values.get("y") ?? 0}px)`);
  if (values.has("scale")) transform.push(`scale(${values.get("scale")})`);
  if (transform.length) frame.transform = transform.join(" ");
  if (values.has("opacity")) frame.opacity = String(values.get("opacity"));
  if (values.has("height")) frame.height = `${values.get("height")}px`;
  if (values.has("width")) frame.width = `${values.get("width")}px`;
  return frame;
}

function track(node: Element, pseudoElement = ""): Track {
  let byPseudo = tracks.get(node);
  if (!byPseudo) tracks.set(node, (byPseudo = new Map()));
  let found = byPseudo.get(pseudoElement);
  if (!found) byPseudo.set(pseudoElement, (found = { channels: new Map(), animation: null, waiting: [] }));
  return found;
}

function play(node: Element, pseudoElement: string, current: Track): number {
  const start = now();
  current.animation?.cancel();
  current.animation = null;
  if (current.channels.size === 0) return 0;
  const end = Math.max(...[...current.channels.values()].map((channel) => channel.end));
  const duration = Math.max(FRAME_MS, end - start);
  const count = Math.max(2, Math.ceil(duration / FRAME_MS) + 1);
  const frames: Keyframe[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = start + (duration * i) / (count - 1);
    frames.push(keyframe(new Map([...current.channels].map(([property, channel]) => [property, sample(channel, at).value]))));
  }
  const animation = node.animate(frames, { duration, fill: "forwards", pseudoElement: pseudoElement || undefined });
  current.animation = animation;
  // A move that continues one in flight keeps the clock, so it carries on from the very instant
  // the last one left off. A move from rest starts on the next frame the browser draws, so its
  // first frame shows where it begins however long this frame takes, and the springs start then.
  const continuing = [...current.channels.values()].some((channel) => sample(channel, start).velocity !== 0);
  if (continuing) animation.startTime = start;
  else animation.ready?.then(() => {
    const shift = Number(animation.startTime) - start;
    if (current.animation !== animation || !(shift > 0)) return;
    for (const channel of current.channels.values()) {
      channel.start += shift;
      channel.end += shift;
    }
  }, () => {});
  animation.finished.then(() => {
    if (current.animation !== animation) return;
    rest(node, pseudoElement, current);
  }, () => {});
  return duration;
}

/** The move has ended: values that go back to the element's own CSS are dropped, held ones stay. */
function rest(node: Element, pseudoElement: string, current: Track): void {
  for (const [property, channel] of current.channels) {
    if (!channel.hold) current.channels.delete(property);
  }
  current.animation?.cancel();
  current.animation = null;
  if (current.channels.size > 0) {
    const frame = keyframe(new Map([...current.channels].map(([property, channel]) => [property, channel.target])));
    current.animation = node.animate([frame, frame], { duration: 1, fill: "forwards", pseudoElement: pseudoElement || undefined });
  } else {
    tracks.get(node)?.delete(pseudoElement);
  }
  const waiting = current.waiting;
  current.waiting = [];
  for (const done of waiting) done();
}

/** Move `node` to `to` on the named spring, from wherever it is now and at whatever speed.
 *  Returns how long until it rests (ms) and a promise for that moment. */
export function move(node: Element, to: MotionValues, springName: SpringName, options: MoveOptions = {}): { duration: number; finished: Promise<void> } {
  const pseudoElement = options.pseudoElement ?? "";
  const current = track(node, pseudoElement);
  const at = now();
  const spring = SPRINGS[springName];
  for (const [key, target] of Object.entries(to) as [Property, number][]) {
    const existing = current.channels.get(key);
    const moving = existing ? sample(existing, at) : null;
    const given = options.from?.[key];
    let value: number;
    if (given !== undefined) value = given;
    else if (moving) value = moving.value;
    else if (key in REST) value = REST[key];
    else if (pseudoElement === "") value = key === "height" ? node.getBoundingClientRect().height : node.getBoundingClientRect().width;
    else value = target;
    const velocity = moving?.velocity ?? 0;
    const delay = options.delay ?? 0;
    const settle = reduced() ? 0 : settleTime(spring, value - target, velocity, epsilon(key));
    current.channels.set(key, { from: value, v0: velocity, target, start: at, delay, spring, end: at + delay + settle * 1000, hold: options.hold ?? false });
  }
  const finished = new Promise<void>((resolve) => current.waiting.push(resolve));
  if (reduced()) {
    rest(node, pseudoElement, current);
    return { duration: 0, finished };
  }
  const duration = play(node, pseudoElement, current);
  return { duration, finished };
}

/** Stop drawing the node's motion but keep its springs, so a layout can be measured without it.
 *  The next `move` continues from the same place and speed. Call it in the same task. */
export function hold(node: Element): void {
  const current = tracks.get(node)?.get("");
  if (!current) return;
  const at = now();
  for (const channel of current.channels.values()) {
    const { value, velocity } = sample(channel, at);
    channel.from = value;
    channel.v0 = velocity;
    channel.start = at;
    channel.delay = 0;
  }
  current.animation?.cancel();
  current.animation = null;
}

/** Where the node's moving value stands now, or its resting value when it is still. */
export function valueNow(node: Element, property: Property): number {
  const channel = tracks.get(node)?.get("")?.channels.get(property);
  return channel ? sample(channel, now()).value : REST[property] ?? 0;
}

/** Whether the node has a move in flight or held. */
export function isMoving(node: Element, pseudoElement = ""): boolean {
  return (tracks.get(node)?.get(pseudoElement)?.channels.size ?? 0) > 0;
}

/** Drop every spring on the node at once and give it back to its CSS. */
export function release(node: Element): void {
  const byPseudo = tracks.get(node);
  if (!byPseudo) return;
  for (const [pseudoElement, current] of byPseudo) {
    current.channels.clear();
    rest(node, pseudoElement, current);
  }
}

/** A change of colour (or any value CSS can blend) on a named spring, from rest. Colour needs no
 *  speed to keep: a new change starts from the colour on screen. */
export function blend(node: Element, frames: Keyframe[], springName: SpringName): Animation | null {
  if (reduced() || typeof node.animate !== "function") return null;
  const { easing, milliseconds } = cssSpring(SPRINGS[springName]);
  return node.animate(frames, { duration: milliseconds, easing });
}
