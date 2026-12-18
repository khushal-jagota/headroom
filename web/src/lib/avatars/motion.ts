/**
 * Avatar motion: the one owner of avatar timing. Gaze, tilt, press, blink, the spiral's turn,
 * the entrance after a change and the editor's idle glances are all here, and nowhere else.
 *
 * Every duration comes from a Panels motion token, read once (TIMING below). The easing is an
 * exponential approach per frame. To move onto a shared spring system, replace `step` (one
 * avatar's pose for one frame) and TIMING; the registration and frame loop stay as they are.
 *
 * One frame request serves every avatar. An avatar moves only while something drives it:
 * the pointer over its row, a press, a blink or a change. It stops at rest, offscreen, in a
 * hidden or unfocused window and under reduced motion, which also leaves every avatar still.
 */
import { paintFelt, restingPose, type AvatarPose, type AvatarRole, type FeltLook } from "./felt";

const { sin, pow, abs, exp, PI } = Math;
const TAU = 2 * PI;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, l = 0, h = 1) => Math.max(l, Math.min(h, v));
const SPIRAL = 9, LIDDED_BELOW = 8;

let timing: { fast: number; blink: number; enter: number; lookBack: number; drift: number; turn: number } | null = null;
/** Durations in ms, from the motion tokens. */
function TIMING() {
  if (timing) return timing;
  const style = getComputedStyle(document.documentElement);
  const ms = (name: string) => { const v = style.getPropertyValue("--" + name).trim(); return parseFloat(v) * (v.endsWith("ms") ? 1 : 1000) || 0; };
  timing = { fast: ms("motion-fast"), blink: ms("motion-slow"), enter: ms("motion-enter"), lookBack: ms("seam-crossfade"), drift: ms("motion-loop-bounce"), turn: ms("motion-loop-spin") };
  return timing;
}

/** One painted avatar and its motion. */
export interface AvatarMotion extends AvatarPose {
  readonly el: HTMLCanvasElement;
  readonly px: number;
  readonly role: AvatarRole;
  look: FeltLook;
  tx: number; ty: number; last: number; visible: boolean;
  down: boolean; press: number; lids: number; change: number; turn: number; pointer: number;
  bounds: DOMRect | null;
}

const avatars = new Map<HTMLCanvasElement, AvatarMotion>();
const moving = new Set<AvatarMotion>();
let frame = 0, drag: AvatarMotion | null = null, attentive: AvatarMotion | null = null;
let wait: ReturnType<typeof setTimeout> | undefined, lookBack: ReturnType<typeof setTimeout> | undefined;
let editor: { pop: HTMLElement; hero: AvatarMotion } | null = null;
let installed = false;

const motionOff = () => matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => motionOff().matches || document.hidden;

function paint(o: AvatarMotion) { paintFelt(o.el, o.px, o.role, o.look, o); }
function schedule(o: AvatarMotion | null | undefined) {
  if (!o?.visible || !o.el.isConnected || reduced()) return;
  if (!moving.has(o)) { o.last = performance.now(); moving.add(o); }
  if (!frame) frame = requestAnimationFrame(animate);
}
function still(o: AvatarMotion) {
  const changed = moving.has(o) || o.tx || o.ty || o.turn || o.hit;
  Object.assign(o, restingPose(), { tx: 0, ty: 0, down: false, press: 0, lids: 0, change: 0, turn: 0 });
  moving.delete(o);
  if (changed && o.el.isConnected) paint(o);
}
function point(o: AvatarMotion | null | undefined, x = 0, y = 0) {
  if (!o || reduced() || !o.visible || (o.tx === x && o.ty === y)) return;
  o.tx = x; o.ty = y; schedule(o);
}
function wind(o: AvatarMotion | null | undefined) {
  if (o?.look.eyes === SPIRAL && o.visible && !o.turn && !reduced()) { o.turn = performance.now(); schedule(o); }
}
/** A press or a change: a short dip, a blink, or a spiral turn. A change also settles the new look in. */
export function react(o: AvatarMotion | null | undefined, change = false) {
  if (!o || !o.visible || reduced()) return;
  const now = performance.now();
  if (change) o.change = now;
  if (o.look.eyes === SPIRAL) wind(o);
  else if (o.look.eyes < LIDDED_BELOW && !change) o.lids = now;
  o.press = now; schedule(o);
}

/** One avatar's pose for one frame. Returns true when it has come to rest. */
function step(o: AvatarMotion, now: number, dt: number): boolean {
  const { fast, blink, enter, turn } = TIMING();
  const lazy = 1 - exp(-dt / (fast * .86)), snappy = 1 - exp(-dt / (fast * .42));
  o.x = mix(o.x, o.tx, lazy); o.y = mix(o.y, o.ty, lazy);
  o.gx = mix(o.gx, o.tx, snappy); o.gy = mix(o.gy, o.ty, snappy);
  const press = o.press > 0 && now - o.press <= fast;
  o.hit = mix(o.hit, o.down || press ? 1 : 0, press ? snappy : 1 - exp(-dt / (fast * .61)));
  if (o.lids && now - o.lids >= blink) o.lids = 0;
  o.blink = o.lids ? pow(sin(PI * clamp((now - o.lids) / blink)), 3) : 0;
  if (o.turn) {
    const u = clamp((now - o.turn) / (2 * turn));
    o.spin = 2 * TAU * (u + sin(PI * u) * .22);
    if (u === 1 || o.look.eyes !== SPIRAL) { o.turn = 0; o.spin = 0; }
  }
  if (o.change && now - o.change >= enter) o.change = 0;
  // The new look settles from a slight turn. The outline stays intact.
  o.progress = o.change ? 1 - pow(1 - clamp((now - o.change) / enter), 3) : 1;
  if (!o.turn && !o.change && !press && !o.lids && abs(o.x - o.tx) + abs(o.y - o.ty) + (o.down ? 1 - o.hit : o.hit) < .002) {
    o.x = o.gx = o.tx; o.y = o.gy = o.ty; o.hit = o.down ? 1 : 0;
    return true;
  }
  return false;
}
function animate(now: number) {
  frame = 0;
  for (const o of moving) {
    if (!o.el.isConnected || !o.visible || reduced()) { moving.delete(o); continue; }
    const dt = clamp(now - o.last, 1, 50); o.last = now;
    if (step(o, now, dt)) moving.delete(o);
    paint(o);
  }
  if (moving.size) frame = requestAnimationFrame(animate);
}

let visibility: IntersectionObserver | null = null;
function attend(o: AvatarMotion, r: DOMRect, x: number, y: number) {
  const dx = (x - r.left - r.width / 2) / r.width, dy = (y - r.top - r.height / 2) / r.height;
  const divisor = Math.max(.56, Math.hypot(dx, dy)), q = o.role === "hero" ? 1 : .86;
  point(o, dx / divisor * q, dy / divisor * q);
}
function rest() {
  clearTimeout(wait); clearTimeout(lookBack); wait = lookBack = undefined;
  if (attentive) { point(attentive); attentive = null; }
}
/** In the editor, the large avatar glances away now and then, and looks back. */
function glance() {
  clearTimeout(wait); clearTimeout(lookBack); wait = lookBack = undefined;
  if (!editor || reduced()) return;
  const { drift, lookBack: back } = TIMING();
  wait = setTimeout(() => {
    const o = editor?.hero;
    if (!o || reduced()) return;
    // Offscreen or held: try again later rather than stop glancing.
    if (!o.visible || drag) { wait = setTimeout(glance, drift * 2); return; }
    if (!o.turn && !moving.has(o)) {
      if (o.look.eyes === SPIRAL) wind(o);
      else {
        if (o.look.eyes < LIDDED_BELOW) o.lids = performance.now();
        const x = o.tx, y = o.ty;
        point(o, x > .15 ? x - .52 : x + .52, y * .59 - .16);
        lookBack = setTimeout(() => { if (o.el.isConnected && !drag) point(o, x, y); }, back);
      }
    }
    wait = setTimeout(glance, drift * 2);
  }, drift * (2.5 + Math.random()));
}
// A scroll can put a different card under a stationary pointer.
let railPointer: { x: number; y: number } | null = null;
function leaveRailOnTouch(event: PointerEvent) {
  if (event.pointerType === "touch" && railPointer) { railPointer = null; rest(); }
}
function followRail() {
  if (!railPointer || editor || drag || reduced()) return;
  const { x, y } = railPointer;
  follow(document.elementFromPoint(x, y), x, y);
}

/** The avatar under the pointer follows it: the one in the hovered row, or the editor's. */
function onPointer(e: PointerEvent) {
  if (e.pointerType === "touch" && !drag) { leaveRailOnTouch(e); return; }
  if (reduced()) return;
  const target = e.target instanceof Element ? e.target : null;
  railPointer = target?.closest("[data-active-work-scroll]") ? { x: e.clientX, y: e.clientY } : null;
  follow(target, e.clientX, e.clientY);
}
function follow(target: Element | null, x: number, y: number) {
  const canvas = target?.closest("[data-avatar-gaze]")?.querySelector<HTMLCanvasElement>("canvas[data-felt]");
  const o = drag ?? editor?.hero ?? (canvas ? avatars.get(canvas) : undefined);
  if (attentive && o !== attentive) { point(attentive); attentive = null; }
  if (!o || !o.visible) return;
  if (editor && !drag && !(target && editor.pop.contains(target))) { point(o); return; }
  attentive = o;
  if (editor) glance();
  const r = drag?.bounds ?? (editor ? editor.hero.bounds : null) ?? o.el.getBoundingClientRect();
  attend(o, r, x, y);
}
function suspend() {
  railPointer = null; drag = null; rest();
  for (const o of avatars.values()) still(o);
  cancelAnimationFrame(frame); frame = 0;
}
function install() {
  if (installed) return;
  installed = true;
  visibility = new IntersectionObserver((entries) => {
    let enteredRail = false;
    for (const item of entries) {
      const o = avatars.get(item.target as HTMLCanvasElement);
      if (!o) continue;
      o.visible = item.isIntersecting;
      if (!o.visible) still(o);
      else if (o.role === "mini") enteredRail = true;
    }
    if (enteredRail) followRail();
  });
  document.addEventListener("scroll", (event) => {
    if (railPointer && event.target instanceof Element && event.target.matches("[data-active-work-scroll]")) followRail();
  }, { capture: true, passive: true });
  document.addEventListener("pointerdown", leaveRailOnTouch, { passive: true });
  document.addEventListener("pointermove", onPointer, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { railPointer = null; if (!drag) { rest(); point(editor?.hero); glance(); } });
  motionOff().addEventListener("change", () => { suspend(); glance(); });
  document.addEventListener("visibilitychange", () => { suspend(); glance(); });
  window.addEventListener("blur", suspend);
  window.addEventListener("focus", glance);
}

/** Starts motion for a painted canvas. Call `release` when the canvas leaves the page. */
export function registerAvatar(el: HTMLCanvasElement, px: number, role: AvatarRole, look: FeltLook): AvatarMotion {
  install();
  const o: AvatarMotion = { el, px, role, look, ...restingPose(), tx: 0, ty: 0, last: 0, visible: true, down: false, press: 0, lids: 0, change: 0, turn: 0, pointer: -1, bounds: null };
  avatars.set(el, o); visibility!.observe(el); paint(o);
  return o;
}
export function releaseAvatar(o: AvatarMotion) {
  visibility?.unobserve(o.el); moving.delete(o); avatars.delete(o.el);
  if (drag === o) drag = null;
  if (attentive === o) attentive = null;
}
/** A new look. While editing, the large avatar settles the change in; a restored look is still. */
export function changeLook(o: AvatarMotion, look: FeltLook, mode: "draft" | "restore" | "quiet") {
  const old = o.look;
  if (old.character === look.character && old.eyes === look.eyes && old.colour === look.colour && old.markStep === look.markStep) { paint(o); return; }
  o.look = look;
  if (old.eyes !== look.eyes) { o.turn = o.spin = o.lids = o.blink = 0; }
  if (mode === "draft" && o.role === "hero" && !reduced()) react(o, old.character !== look.character || old.eyes !== look.eyes);
  if (mode === "restore") still(o);
  paint(o);
}
/** Repaints after the artwork arrived. */
export function repaint(o: AvatarMotion) { paint(o); }

/** The editor's large avatar: gaze follows the pointer over the editor, and it can be dragged. */
export function openEditorMotion(pop: HTMLElement, hero: AvatarMotion) {
  rest();
  editor = { pop, hero };
  hero.bounds = hero.el.getBoundingClientRect();
  glance();
}
export function measureEditorHero() { if (editor) editor.hero.bounds = editor.hero.el.getBoundingClientRect(); }
export function closeEditorMotion() { rest(); editor = null; }
export function playAvatar(o: AvatarMotion) { react(o); }
export function windAvatar(o: AvatarMotion) { wind(o); }
export function pressAvatar(o: AvatarMotion, e: PointerEvent, capture: Element) {
  if (reduced() || e.button !== 0 || drag) return;
  rest(); drag = o; o.bounds = o.el.getBoundingClientRect(); o.down = true; o.pointer = e.pointerId;
  capture.setPointerCapture(e.pointerId);
  attend(o, o.bounds, e.clientX, e.clientY); schedule(o);
}
export function liftAvatar(o: AvatarMotion, e: PointerEvent) {
  if (drag !== o || o.pointer !== e.pointerId) return;
  o.down = false; drag = null;
  point(o); if (e.type === "pointerup") react(o); else schedule(o);
  glance();
}
export function motionReduced(): boolean { return reduced(); }

/** A decorative hero can watch a whole panel without taking pointer events itself. */
export function followPointer(hero: AvatarMotion, panel: HTMLElement) {
  function reset() { point(hero); }
  function move(event: PointerEvent) {
    if (event.pointerType === "touch" || reduced() || !hero.visible) return;
    const bounds = hero.el.getBoundingClientRect();
    if (bounds.width) attend(hero, bounds, event.clientX, event.clientY);
  }
  panel.addEventListener("pointermove", move, true);
  panel.addEventListener("pointerleave", reset);
  panel.addEventListener("pointercancel", reset);
  return () => {
    panel.removeEventListener("pointermove", move, true);
    panel.removeEventListener("pointerleave", reset);
    panel.removeEventListener("pointercancel", reset);
  };
}
