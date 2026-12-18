/**
 * Felt 2: paints one avatar into a canvas. The artwork, accents and eye geometry are the approved
 * design's (Ticket "Implement Felt 2 Manager avatars"). Each character is a 344 × 344 cutout
 * compiled from the artwork, stored as deflated R, G, B and coverage planes in ./felt/*.felt.
 * Its green and red keyed pixels take the Manager's colour and its accent. One unit square is 100 × 100.
 * Motion lives in ./motion.ts; this file only draws a pose.
 */
import { AVATAR_COLOURS, AVATAR_CHARACTERS, AVATAR_EYES, type Avatar, type AvatarCharacter } from "../../../../server/managers/logic/avatar";

const { PI, sin, cos, min, max } = Math;
const TAU = 2 * PI;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, l = 0, h = 1) => max(l, min(h, v));

/** Where a painted avatar sits. It decides the detail and the cutout size. */
export type AvatarRole = "mini" | "peek" | "head" | "settled" | "still" | "hero" | "choice" | "eyes";
/** A pose: pointer offset (x, y), gaze (gx, gy), press (hit), lids (blink), spiral turn, entrance progress. */
export interface AvatarPose { x: number; y: number; gx: number; gy: number; progress: number; hit: number; blink: number; spin: number; }
export const restingPose = (): AvatarPose => ({ x: 0, y: 0, gx: 0, gy: 0, progress: 1, hit: 0, blink: 0, spin: 0 });
/** The painted form of an avatar: catalog indices and the colour index (0–12 are colour-1 to colour-13, 13 is gold, 14 is steel). */
export interface FeltLook { character: number; eyes: number; colour: number; markStep?: "rest" | "lit"; }
const GOLD = AVATAR_COLOURS.indexOf("colour-gold");
/** The colour index of a colour family, such as "colour-3" or "colour-gold". */
export function colourIndex(family: string | null | undefined): number {
  return Math.max(0, AVATAR_COLOURS.findIndex(key => key === family));
}
export function feltLook(avatar: Avatar, colour: string | null | undefined): FeltLook {
  return { character: AVATAR_CHARACTERS.indexOf(avatar.character), eyes: AVATAR_EYES.indexOf(avatar.eyes), colour: colourIndex(colour) };
}

// The artwork numbers its cutouts; the catalog order maps to them.
const KINDS = [21, 22, 20, 19, 23, 18, 6, 7, 9, 10, 11, 12, 13, 14, 16, 5, 2, 4];
const ORBIT = 14;
const EDGE = 344, AREA = EDGE * EDGE;

const sources = import.meta.glob<string>("./felt/*.felt", { query: "?url", import: "default", eager: true });
const tiles = new Map<number | "moon", Uint8Array>();
const loading = new Map<string, Promise<void>>();
let moon: HTMLCanvasElement | null = null;

function slab(n: number): HTMLCanvasElement { const c = document.createElement("canvas"); c.width = c.height = n; return c; }
async function fetchPlanes(name: string): Promise<Uint8Array> {
  const response = await fetch(sources[`./felt/${name}.felt`]);
  if (!response.ok || !response.body) throw new Error(`Avatar artwork ${name} did not load`);
  const data = new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (data.length !== 4 * AREA) throw new Error(`Avatar artwork ${name} is incomplete`);
  return data;
}
function load(name: string, done: (data: Uint8Array) => void): Promise<void> {
  let pending = loading.get(name);
  if (!pending) {
    pending = fetchPlanes(name).then(done);
    pending.catch(() => loading.delete(name));
    loading.set(name, pending);
  }
  return pending;
}
/** Whether a character's artwork is in memory, so it paints at once. */
export function feltReady(character: number): boolean {
  const kind = KINDS[character];
  return tiles.has(kind) && (kind !== ORBIT || moon !== null);
}
/** Loads a character's artwork once. Each file is fetched only when a screen first shows it. */
export function loadFelt(character: AvatarCharacter | number): Promise<void> {
  const index = typeof character === "number" ? character : AVATAR_CHARACTERS.indexOf(character);
  const name = AVATAR_CHARACTERS[index], kind = KINDS[index];
  const own = load(name, (data) => { tiles.set(kind, data); });
  if (kind !== ORBIT) return own;
  return Promise.all([own, load("moon", (data) => { moon = tissue(data); })]).then(() => undefined);
}

// Each colour's semantic steps, sampled once from the tokens as RGB.
const STEPS = ["deep", "rest", "lit", "fill", "light"] as const;
const ACCENTS = [13, 13, 5, 1, 2, 13, 2, 5, 13, 5, 1, 3, 7, 1, GOLD];
let shades: Uint8ClampedArray | null = null;
const palette = { ink: "", ivory: "", white: "", deep: [] as string[] };
function sampleTokens(): void {
  if (shades) return;
  const style = getComputedStyle(document.documentElement), token = (name: string) => style.getPropertyValue("--" + name).trim();
  const sampler = Object.assign(document.createElement("canvas"), { width: AVATAR_COLOURS.length, height: STEPS.length }).getContext("2d", { willReadFrequently: true })!;
  for (const [x, key] of AVATAR_COLOURS.entries()) for (const [y, step] of STEPS.entries()) {
    sampler.fillStyle = token(`${key}-${step}`); sampler.fillRect(x, y, 1, 1);
  }
  shades = sampler.getImageData(0, 0, AVATAR_COLOURS.length, STEPS.length).data;
  palette.ink = token("stage-ground"); palette.ivory = token("tone-strong"); palette.white = token("media-overlay-text");
  palette.deep = AVATAR_COLOURS.map((key) => token(`${key}-deep`));
}
const tint = (index: number, step: number) => shades!.subarray(4 * (index + AVATAR_COLOURS.length * step), 4 * (index + AVATAR_COLOURS.length * step) + 3);

// One shared workspace for unpacking, made on first use so the module loads without a DOM.
let work: { scratch: HTMLCanvasElement; brush: CanvasRenderingContext2D; image: ImageData } | null = null;
function workspace() {
  if (!work) { const scratch = slab(EDGE), brush = scratch.getContext("2d")!; work = { scratch, brush, image: brush.createImageData(EDGE, EDGE) }; }
  return work;
}
const layers = new Map<number, HTMLCanvasElement>(), large = new Map<number, HTMLCanvasElement>(), dyes = new Map<number, Uint8ClampedArray>();
function tissue(d: Uint8Array): HTMLCanvasElement {
  const { image } = workspace(), raw = image.data;
  for (let i = 0, j = 0; i < AREA; i++, j += 4) { raw[j] = d[i]; raw[j + 1] = d[i + AREA]; raw[j + 2] = d[i + AREA * 2]; raw[j + 3] = d[i + AREA * 3]; }
  const c = slab(EDGE); c.getContext("2d")!.putImageData(image, 0, 0); return c;
}
// The rail mark takes rest or lit in the felt shadows, with the same highlights as the portrait.
function dye(col: number, mini: boolean, markStep: FeltLook["markStep"], key: number): Uint8ClampedArray {
  const cached = dyes.get(key); if (cached) return cached;
  const [R, G, B] = Array.from(tint(col, 3), (v, i) => mix(v, tint(col, 4)[i], col === GOLD ? .40 : .12));
  const shadow = markStep && tint(col, STEPS.indexOf(markStep));
  const [AR, AG, AB] = tint(ACCENTS[col], col === GOLD ? 3 : 4);
  const gain = (mini ? 1.33 : 1.13) * (col === GOLD ? 1.15 : 1);
  const d = new Uint8ClampedArray(512 * 4);
  for (let i = 0; i < 256; i++) {
    const j = i * 4, t = min(1.34, i * gain / 109), s = max(0, i - 127) * .58;
    const light = clamp(t, 0, 1);
    d[j] = (shadow ? mix(shadow[0], R, light) : R) * t + s;
    d[j + 1] = (shadow ? mix(shadow[1], G, light) : G) * t + s;
    d[j + 2] = (shadow ? mix(shadow[2], B, light) : B) * t + s;
    d[j + 1024] = AR * (i / 179); d[j + 1025] = AG * (i / 179); d[j + 1026] = AB * (i / 179);
  }
  dyes.set(key, d); return d;
}
/** The dyed cutout of one character in one colour, cached: 40 small ones and 3 full ones. */
function layer(kind: number, look: FeltLook, mini: boolean, full: boolean): HTMLCanvasElement {
  const { colour: col, markStep } = look;
  const dyeKey = col * 4 + (markStep === "lit" ? 3 : markStep === "rest" ? 2 : mini ? 1 : 0);
  const key = kind * AVATAR_COLOURS.length * 4 + dyeKey, cache = full ? large : layers, limit = full ? 3 : 40;
  const cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return cached; }
  const { scratch, brush, image } = workspace();
  const raw = tiles.get(kind)!, table = dye(col, mini, markStep, dyeKey), d = image.data;
  for (let i = 0, j = 0; i < AREA; i++, j += 4) {
    const alpha = raw[i + AREA * 3];
    d[j + 3] = alpha;
    if (!alpha) continue;
    const r = raw[i], g = raw[AREA + i], b = raw[AREA * 2 + i];
    if (!b && ((!r && g > (kind === 18 ? 15 : 7)) || (!g && r > 40))) {
      const index = g ? g * 4 : 1024 + r * 4;
      d[j] = table[index]; d[j + 1] = table[index + 1]; d[j + 2] = table[index + 2];
    } else { d[j] = r; d[j + 1] = g; d[j + 2] = b; }
  }
  const n = full ? EDGE : mini ? 84 : 144;
  const upper = slab(n), ctx = upper.getContext("2d")!;
  if (full) ctx.putImageData(image, 0, 0);
  else { brush.putImageData(image, 0, 0); ctx.imageSmoothingQuality = "high"; ctx.drawImage(scratch, 0, 0, n, n); }
  if (cache.size >= limit) cache.delete(cache.keys().next().value!);
  cache.set(key, upper);
  return upper;
}

/** The pixel size of a canvas for a displayed size: the full cutout above 80 px, else 2–3× the device. */
export function canvasPixels(px: number): number {
  // A page rendered on the server has no device yet; it paints after it mounts.
  return px > 80 ? EDGE : Math.ceil(px * min(3, max(2, globalThis.devicePixelRatio ?? 2)));
}
// Only active sidebar cards use mini. Measure the cutout at rest once per character
// and resolution. Keep that offset through every tilt, glance and color change.
const railOffsets = new Map<string, number>();
function railOffset(ctx: CanvasRenderingContext2D, px: number, look: FeltLook) {
  const size = ctx.canvas.width, key = `${look.character}:${size}`;
  const cached = railOffsets.get(key);
  if (cached !== undefined) return cached;
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / 100, size / 100);
  felt(ctx, px, "mini", look, restingPose(), false);
  ctx.restore();
  const data = ctx.getImageData(0, 0, size, size).data;
  let left = size;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 40) left = min(left, (i >> 2) % size);
  }
  const offset = Math.round(4 * size / px) - left;
  railOffsets.set(key, offset);
  ctx.clearRect(0, 0, size, size);
  return offset;
}

/** Paints a look in a pose. Returns false while the artwork is still loading. */
export function paintFelt(el: HTMLCanvasElement, px: number, role: AvatarRole, look: FeltLook, pose: AvatarPose = restingPose()): boolean {
  if (!feltReady(look.character)) return false;
  sampleTokens();
  const ctx = el.getContext("2d")!, size = el.width;
  ctx.clearRect(0, 0, size, size);
  const offset = role === "mini" ? railOffset(ctx, px, look) : 0;
  ctx.save(); ctx.translate(size / 2 + offset, size / 2);
  const scale = size / 100 * (1 - .024 * pose.hit);
  ctx.scale(scale, scale);
  if (pose.progress < 1) { const t = 1 - pose.progress; ctx.translate(0, t * 2); ctx.rotate(-.05 * t); }
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  felt(ctx, px, role, look, pose, px <= 28);
  ctx.restore();
  return true;
}

const SOCKET = [
  [64, 225, 258], [64, 245, 256], [59, 258, 256], [72, 191, 257], [61, 220, 256], [66, 215, 256],
  [56, 224, 274], [56, 224, 254], [56, 224, 235], [57, 219, 276], [57, 219, 254], [57, 219, 240],
  [59, 164, 255], [51, 255, 242], [59, 227, 234], [42, 354, 256], [53, 245, 255], [42, 226, 250],
  [56, 235, 236], [40, 230, 257], [66, 254, 256], [55, 260, 264], [53, 362, 255], [67, 236, 257],
];
const CREAM = "#f4ddac";
type Pen = CanvasRenderingContext2D;
function polygon(p: Pen, points: number[]) { p.beginPath(); for (let j = 0; j < points.length; j += 2) p.lineTo(points[j], points[j + 1]); p.closePath(); }
function fill(p: Pen, c: string, shape?: Path2D) { p.fillStyle = c; if (shape) p.fill(shape); else p.fill(); }
function dot(p: Pen, x: number, y: number, w: number, h: number, c: string) { p.beginPath(); p.ellipse(x, y, w, h, 0, 0, TAU); fill(p, c); }
function line(p: Pen, c: string, w: number, shape: Path2D) { p.lineWidth = w; p.strokeStyle = c; p.stroke(shape); }
function rect(p: Pen, x: number, y: number, w: number, h: number, r: number, c: string) { p.beginPath(); p.roundRect(x, y, w, h, r); fill(p, c); }
const paths = new Map<string, Path2D>();
function path(p: Pen, d: string, c?: string): Path2D {
  let shape = paths.get(d);
  if (!shape) { shape = new Path2D(d); if (paths.size < 400) paths.set(d, shape); }
  if (c) fill(p, c, shape);
  return shape;
}
function spark(p: Pen, x: number, y: number, n: number, r: number, b: number, angle: number, c: string) {
  const ps: number[] = [];
  for (let i = 0; i < 2 * n; i++) { const t = angle + PI * i / n, m = i % 2 ? b : r; ps.push(x + m * cos(t), y + m * sin(t)); }
  polygon(p, ps); fill(p, c);
}

function felt(p: Pen, px: number, role: AvatarRole, look: FeltLook, a: AvatarPose, tiny: boolean) {
  const kind = KINDS[look.character], col = look.colour, upper = layer(kind, look, tiny, px > 80), orbit = kind === ORBIT ? moon : null;
  const { x, y, gx, hit, blink } = a;
  const [space, level, middle] = SOCKET[kind], object = kind >= 12 && kind !== 18 && kind !== 21, swatch = role === "eyes";
  const cx = (middle / 512 - .5) * 100;
  const cy = ((level + (kind >= 9 && kind <= 10 ? 19 : kind === 11 ? 19 : kind === 18 ? 0 : kind >= 15 ? 2 : 0)) / (kind === 11 ? 530 : kind >= 6 && kind < 9 ? 493 : 512) - .5) * 100;
  const studio = kind >= 6 && kind < 12 || kind === 18 || kind === 21;
  const base = swatch ? 1 : kind === 23 ? .87 : kind === 20 ? .972 : kind === 14 ? .83 : studio ? .902 : tiny ? .943 : .916;
  if (swatch) {
    p.beginPath(); p.roundRect(-45, -31, 90, 62, 11); p.clip();
    const mag = object ? 1.54 : 1.98;
    p.scale(mag, mag); p.translate(-cx, -cy);
  } else {
    if (kind === 23) p.translate(0, (hit * 2.1 - .85 * Math.sin(gx * 3.14)) * (tiny ? .25 : 1));
    p.translate(x * (tiny ? .35 : 1.35), y * (tiny ? .35 : 1.02) + hit * (tiny ? .25 : .74) - (studio ? 1.12 : 0));
    p.rotate((x * (kind === 13 ? .21 : kind === 16 ? .235 : studio ? .074 : .093) + hit * (object ? -.084 : .035)) * (tiny ? .34 : 1));
    p.scale(base, base);
  }
  // The moon follows a shallow orbit while the gaze follows the pointer.
  const angle = gx * .59 + hit * .72, orbX = 40.5 * cos(angle) - 16 * sin(angle), orbY = -32 + 24 * sin(angle);
  const satellite = () => { p.save(); p.translate(orbX - 31.3, orbY + 32.5); p.drawImage(orbit!, -50, -50, 100, 100); p.restore(); };
  if (orbit && angle < -.22) satellite();
  p.drawImage(upper, -50, -50, 100, 100);
  if (orbit && angle >= -.22) satellite();
  const opened = max(.05, 1 - blink * .97);
  p.translate(cx + (object ? gx * 3 : 0), cy + (object ? a.gy * 3 : 0));
  if (kind === 12 && !tiny && !swatch) {
    p.save(); p.translate(-18, 12.4);
    rect(p, 0, 0, 4.4, 1.15, .28, CREAM);
    if (hit > .01) { p.globalAlpha = hit; for (let i = 0; i < 4; i++) rect(p, 6 + 3 * i, 0, 2, 1.15, .2, CREAM); }
    p.restore();
  }
  if (kind === 16 && !tiny && !swatch) {
    p.save(); p.translate(21, -31); p.rotate(gx * .43);
    spark(p, 0, 0, 4, 2 + 1.5 * hit + gx * 1.25, .84, 0, palette.ivory);
    p.restore();
  }
  drawEyes(p, role, kind, look.eyes, a, tiny, col, space / 5.12, opened);
}

// Half width, half height.
const EYE_SIZES = [
  [8.36, 4.05], [6.91, 6.85], [8.95, 5.84], [7.82, 5.4], [3.47, 5.62],
  [7.62, 5.59], [8.57, 5.2], [7.67, 4.41], [6.88, 6.45], [7.24, 7.24], [7.48, 6.51], [7.57, 6.58],
];
// Dark lines on a solid iris. A wider track is easier to distinguish at small sizes.
let trance: Path2D[] | null = null;
function spiralTracks(): Path2D[] {
  trance ??= [1.05, 1.5, 2.28].map((turns) => {
    const curve = new Path2D();
    for (let n = 0; n <= 96; n++) {
      const k = n / 96, r = 8.36 * k, t = (k - 1) * turns * 2 * Math.PI + .2;
      if (n === 0) curve.moveTo(0, 0); else curve.lineTo(Math.cos(t) * r, Math.sin(t) * r);
    }
    return curve;
  });
  return trance;
}

function drawEyes(p: Pen, role: AvatarRole, kind: number, eyes: number, a: AvatarPose, tiny: boolean, col: number, spacing: number, opened: number) {
  const { gx, gy, hit } = a, object = kind >= 12 && kind !== 18 && kind !== 21;
  const [w, h] = EYE_SIZES[eyes];
  const ink = palette.ink;
  let scaleX = 1, scaleY = 1, gap = spacing, dx = 0, dy = 0;
  if (object) {
    const flower = kind === 13, flare = kind === 16, pc = kind === 12;
    const boost = kind === 19 ? 1.08 : kind === 20 ? 1.61 : kind === 22 ? 1.29 : kind === 23 ? 1.48 : flower ? 1.25 : flare ? 1.32 : 1.56;
    const squareCorner = eyes === 2;
    const edge = kind === 19 ? (squareCorner ? 16 : 17.65) : kind === 20 ? 29.7 : kind === 22 ? 21.18 : kind === 23 ? (squareCorner ? 23.03 : 24.41) : flower ? (squareCorner ? 19.9 : 21.78) : flare ? (squareCorner ? 22 : 23.8) : pc ? 24.25 : 31.6;
    scaleX = scaleY = boost;
    if (!pc) {
      if (eyes === 1) scaleX = scaleY = kind === 19 ? 1.154 : kind === 22 ? 1.39 : flower ? 1.45 : flare ? 1.55 : kind === 23 ? 1.62 : 1.74;
      if (eyes === 3) scaleY *= flower ? 1.14 : 1.065;
    }
    if (eyes === 1 || eyes === 9 || eyes === 8 || eyes === 10 || eyes === 11) scaleX = scaleY = min(scaleX, (edge - 1.6) / (w * 2));
    if (eyes === 4) scaleX *= 1.11;
    scaleX = min(scaleX, (edge - 1.1) / (2 * w));
    if (tiny) scaleY *= 1.075;
    const extent = w * scaleX;
    gap = clamp(spacing, extent + 1.04, edge - extent);
    dx = gx * (clamp(edge - gap - extent, 0, 3) - 3);
    if (pc) dy = -.64 - gy * 1.35;
    if (kind === 19 || kind === 20) dy = -gy * 2.68;
  } else {
    if (kind === 3) { scaleX = 1.09; scaleY = .95; gap = 14; }
    else if (kind === 5) { scaleX = 1.04; gap = 12.78; }
    else if (kind === 4 || kind === 0) { gap = 12.44; scaleX = 1.01; }
    else gap = kind === 2 ? 11.8 : 11.35;
    if (tiny) { scaleY *= 1.145; scaleX *= 1.044; }
    dy = -.54;
  }
  if (eyes === 9 || eyes === 6 || eyes === 1 || eyes >= 10 || eyes === 3) {
    if (!object && (eyes === 9 || eyes === 1)) scaleY *= .94;
    if (eyes === 9 && tiny) { scaleX *= 1.07; scaleY *= 1.06; }
  }
  for (const s of [-1, 1]) {
    p.save();
    const fringe = kind === 8 && s === 1;
    // Widen each opening along its own seam. The hair, center guard and rolled brim stay in front.
    if (!object) {
      const outline = kind === 3 ? "M3.3 -6.68L25.26 -6.34V5.52L3.3 7.11Z" :
        fringe ? "M2.19 -7.52L10.19 -7.51L20.45 -1.11Q17.85 7.42 2.19 7.81Z" :
        kind === 5 ? "M2.4 -6.8Q12.45 -7.5 23.8 -6.31C23.27 4.12 14.76 7.75 2.4 8.04Z" :
        kind === 0 || kind === 4 ? "M2.6 -6.79Q13 -8.67 23.09 -6.32C22.19 3.95 14.71 7.74 2.6 8.21Z" :
        kind === 2 ? "M2.43 -7.32H22.34C21.25 5.05 14.66 8.03 2.43 8.08Z" :
        "M2.26 -7.58H22.32C20.89 4.83 14.55 7.88 2.26 8.01Z";
      const sy = tiny ? 1.086 : 1;
      p.scale(s, sy);
      const opening = path(p, outline);
      if (!tiny) { p.save(); p.globalAlpha = .72; line(p, palette.deep[col], .84, opening); p.restore(); }
      fill(p, ink, opening); p.clip(opening);
      p.scale(s, 1 / sy);
    }
    const focus = fringe;
    p.translate(s * (focus ? 10 : gap) + dx, dy + (focus ? .43 : 0));
    p.scale(scaleX * (focus ? .87 : 1), scaleY * (focus ? .93 : 1) * (eyes >= 10 ? 1 : opened));
    if (eyes === 0) {
      const lid = path(p, "M-8.36 -3.48L8.36 -3.48C7.62 7.16 -7.62 7.16 -8.36 -3.48Z", CREAM);
      p.clip(lid);
      dot(p, clamp(-3.2 + gx * 8.15, -6.27, 6.27), -1.4 + gy * 1.65, 3.14, 3.51, ink);
    } else if (eyes === 1) {
      // Wide and startled. Let the whites carry the expression.
      dot(p, 0, 0, w, h, CREAM);
      p.clip();
      const r = tiny ? 2.79 : 2.28;
      dot(p, gx * 3.91, -.33 + gy * 2.7, r, r, ink);
    } else if (eyes === 3) {
      // Raised inner corners with a drooping outer edge.
      p.scale(s, 1);
      const lid = path(p, "M-7.03 -5.27Q-.56 -1.68 7.79 -.69C7.19 6.97 -7.87 8.32 -7.03 -5.27Z", CREAM);
      p.clip(lid);
      dot(p, -1.7 + s * gx * 3.45, .59 + gy * 1.6, 2.88, 3.04, ink);
    } else if (eyes === 2) {
      p.scale(-s, tiny ? 1.22 : 1);
      const lid = path(p, "M-8.95 -4.68L8.95 1.36Q-1.58 8.77 -8.95 -4.68Z", CREAM);
      p.clip(lid);
      const tx = -s * gx * 3.98 - .48;
      dot(p, tx, -1.47 + .31 * tx + gy * .61, 2.77, 2.93, ink);
    } else if (eyes === 4) {
      rect(p, -w + gx * 2.85, -h + gy * .68, w * 2, h * 2, w, CREAM);
    } else if (eyes === 5) {
      // Skeptic. One raised lid and a low, level second eye.
      if (s < 0) {
        p.translate(0, -.8 + gy * .6); p.rotate(gx * .07);
        dot(p, 0, 0, 5.59, 5.59, CREAM); p.clip();
        dot(p, 1 + gx * 2.78, gy * 2 + .85, 2.52, 2.9, ink);
      } else {
        p.rotate(.125 + gy * .13);
        const lid = path(p, "M-7.5 -.33H7.62C6.33 6.36 -6.02 6.81 -7.5 -.33Z", CREAM);
        p.clip(lid); dot(p, gx * 4.82 - .7, .45 + gy, 2.81, 2.86, ink);
      }
    } else if (eyes === 6) {
      p.scale(s, 1);
      const lid = path(p, "M-8.57 .8Q-4.39 -6.73 8.57 -4.46C6.16 5.75 -1.23 7.1 -8.57 .8Z", CREAM);
      p.clip(lid);
      p.translate(s * gx * 3.46 - .31, .28 + gy * 1.04);
      p.scale((tiny ? 1.26 : 1) + hit * .72, 1);
      path(p, "M0 -7.2C-2.63 -2.95 -2.4 2.92 0 6.35C2.4 2.92 2.63 -2.95 0 -7.2Z", ink);
    } else if (eyes === 7) {
      p.translate(gx * .86, -gy * .8);
      p.rotate(-s * .12);
      path(p, "M-7.67 3.54C-6.41 -6.17 4.06 -8.93 7.67 3.54Q7.74 5.1 6.18 4.19Q.02 -2.52 -6.38 4.26Q-7.88 5.22 -7.67 3.54Z", CREAM);
    } else if (eyes === 8) {
      p.translate(gx * 1.35, gy * .68);
      p.rotate(gx * .34 + s * hit * .45);
      path(p, "M0 -6.45Q1.44 -1.3 6.88 0Q1.46 1.46 0 6.45Q-1.6 1.44 -6.88 0Q-1.46 -1.66 0 -6.45Z", CREAM);
    } else if (eyes === 9) {
      p.translate(gx * .37, gy * .24);
      dot(p, 0, 0, w, h, CREAM);
      p.clip();
      const reducedDetail = role === "choice" || role === "head";
      const tier = tiny ? 0 : reducedDetail ? 1 : 2;
      p.rotate(a.spin + gx * .9 + gy * .68);
      const pen = [3.04, 2.31, 1.67][tier];
      dot(p, 0, 0, pen * .82, pen * .82, ink);
      line(p, ink, pen, spiralTracks()[tier]);
    } else if (eyes === 10) {
      // Standalone crosses keep their original stroke and movement.
      p.translate(.42 * gx, .3 * gy);
      p.rotate(s * .095);
      p.scale(1 - hit * .08, 1 + hit * .06);
      p.translate(gx * 1.1, gy * .93);
      p.rotate(-s * (.12 + hit * .215) + gx * .14);
      p.lineCap = "butt";
      line(p, palette.white, tiny ? 3.22 : 2.56, path(p, "M-3.72 -3.64L3.72 3.64M3.72 -3.64L-3.72 3.64"));
    } else if (eyes === 11) {
      p.translate(gx * .59, gy * .41 + .14);
      p.rotate(.12 * s + .04 * gx);
      // Preserve the heart notch on small stamps.
      const size = (tiny ? .9 : .85) * (1 + hit * .072);
      p.scale(size, size);
      path(p, "M0 -3.15C2.63 -7.88 8.44 -5.95 7.24 -1.32C6.45 1.65 2.45 4.65 0 6.37C-2.45 4.65 -6.45 1.65 -7.24 -1.32C-8.44 -5.95 -2.63 -7.88 0 -3.15Z", CREAM);
    }
    p.restore();
  }
}
