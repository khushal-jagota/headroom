const V = (n: string) => "var(--" + n + ")";
const [bright, ink, mid, deep, dark, night, gold, orange, green, paper] = [
  "gleam",
  "ink",
  "mid",
  "depth",
  "shadow",
  "dusk",
  "honey",
  "coral",
  "aqua",
  "cream",
].map(V);
const repeat = (n: number, f: (index: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join("");
const rand = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const svg = (w: number, h: number, s: string) =>
  '<svg viewBox="0 0 ' +
  w +
  " " +
  h +
  '" width="' +
  w +
  '" height="' +
  h +
  '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
  s +
  "</svg>";
const g = (t: string, body: string, a = 1, cl = "") =>
  '<g opacity="' +
  a +
  '" class="' +
  cl +
  '" transform="' +
  t +
  '">' +
  body +
  "</g>";
const at = (x: number, y: number, s: number, body: string, r = 0, a = 1) =>
  g(
    "translate(" + x + " " + y + ") rotate(" + r + ") scale(" + s + ")",
    body,
    a,
  );
const anim = (cl: string, body: string) => g("", body, 1, cl);
const path = (d: string, c: string, o = 1) =>
  '<path d="' + d + '" fill="' + c + '" opacity="' + o + '"/>';
const line = (d: string, c: string, w = 1, o = 1) =>
  '<path d="' +
  d +
  '" fill="none" stroke="' +
  c +
  '" stroke-width="' +
  w +
  '" opacity="' +
  o +
  '" stroke-linecap="round" stroke-linejoin="round"/>';
const rect = (x: number, y: number, w: number, h: number, c: string, a = 1) =>
  path("M" + x + " " + y + "h" + w + "v" + h + "h-" + w + "Z", c, a);
const dot = (x: number, y: number, r: number, c: string, a = 1) =>
  '<circle cx="' +
  x +
  '" cy="' +
  y +
  '" r="' +
  r +
  '" fill="' +
  c +
  '" opacity="' +
  a +
  '"/>';
const oval = (
  x: number,
  y: number,
  w: number,
  h: number,
  c: string,
  r = 0,
  a = 1,
) =>
  '<ellipse cx="' +
  x +
  '" cy="' +
  y +
  '" rx="' +
  w +
  '" ry="' +
  h +
  '" transform="rotate(' +
  r +
  " " +
  x +
  " " +
  y +
  ')" fill="' +
  c +
  '" opacity="' +
  a +
  '"/>';
const star = (x: number, y: number, s: number, c: string, a = 1) =>
  at(
    x,
    y,
    s,
    path("M0 -6Q.6 -.8 4 0Q.6 .8 0 6Q-.6 .8 -4 0Q-.6 -.8 0 -6", c),
    0,
    a,
  );
function grain() {
  const c = document.createElement("canvas"),
    r = rand(217);
  c.width = c.height = 240;
  const ctx = c.getContext("2d")!,
    im = ctx.createImageData(240, 240);
  for (let i = 0; i < im.data.length; i += 4) {
    const n = Math.floor(r() * 255);
    im.data.set([n, n, n, 255], i);
  }
  ctx.putImageData(im, 0, 0);
  return "url(" + c.toDataURL() + ")";
}
// Match SidebarScene.swift. Only the stable id determines a Manager's print.
export function sceneFor(id: string) {
  return (
    1 +
    new TextEncoder()
      .encode(id)
      .reduce((value, byte) => (value * 31 + byte) % 7, 0)
  );
}

let texture: string;
export function printScene(el: HTMLElement, index: number) {
  texture ??= grain();
  el.style.setProperty("--grain", texture);
  const observer = new ResizeObserver(() => {
    const w = el.clientWidth,
      h = el.clientHeight;
    // The SVG contains only internal shapes and numeric dimensions.
    if (w && h) el.innerHTML = svg(w, h, story(w, h, index));
  });
  observer.observe(el);
  return {
    destroy() {
      observer.disconnect();
    },
  };
}

function story(w: number, h: number, i: number) {
  const n = w < 240,
    r = rand(i * 633 + 183),
    right = w - (n ? 43 : 53),
    horizon = n ? 70 : h - 12;
  const wide = w > 290,
    fullTitle = i === 3 && !n && !wide;
  const shore = n ? 79 : h - 3;
  const sunX = n ? w - 98 : wide ? 95 : 78;
  let sky = "",
    back = "",
    near = "",
    front = "";
  const stars = repeat(Math.floor(w / 10), (j) => {
    let x = r() * w,
      y = r() * (n ? 60 : fullTitle ? 10 : 21);
    return j % 8
      ? dot(x, y, r() * 0.82 + 0.22, paper, 0.2 + r() * 0.55)
      : star(x, y, 0.38 + r() * 0.36, paper, 0.82);
  });
  const gull = path("M-6 -2Q-1 -2 0 0Q3 -3 7 -2Q3 -1 0 2Q-1 0 -6 -2", paper);
  const birds =
    at(-3, 0, 0.74, gull, -9) +
    at(-14, 6, 0.45, gull, 12) +
    at(9, -3, 0.5, gull, 8);
  const pine = (x: number, y: number, s: number, c: string, a: number) => {
    let branch = "M0 -42";
    for (let j = 1; j <= 18; j++)
      branch +=
        " L" +
        (j % 2 ? 1 : 0.54) * (1 + j * 0.35 + r() * 2) +
        " " +
        (-42 + j * 2.15);
    branch += " L1 -4 1 1 -1 1 -1 -4";
    for (let j = 18; j >= 1; j--)
      branch +=
        " L-" +
        (j % 2 ? 1 : 0.6) * (1 + j * 0.35 + r() * 2) +
        " " +
        (-42 + j * 2.15);
    return at(x, y, s, path(branch + "Z", c), 0, a);
  };
  const cottage =
    path("M-10 0V-10L-3 -17H8L15 -10V0Z", deep) +
    path("M-12 -9L-4 -18H9L16 -9H3L-4 -15Z", paper, 0.85) +
    rect(6, -21, 2.4, 5, deep) +
    rect(-7, -8, 3, 4, gold) +
    rect(-2, -8, 3, 4, paper) +
    rect(9, -7, 2.6, 3, gold);
  const hill = (
    y: number,
    slope: number,
    amp: number,
    c: string,
    alpha: number,
  ) => {
    const phase = r() * 7;
    let d = "M-2 " + h;
    for (let x = -2; x < w + 4; x += 2)
      d +=
        " L" +
        x +
        " " +
        (y +
          slope * (x / w - 0.5) +
          Math.cos(x / 29 + phase) * amp +
          r() * 1.3);
    return path(d + "V" + h + "Z", c, alpha);
  };
  if (i !== 4) {
    sky += stars;
    if (i === 1 || i === 7)
      sky += at(
        sunX,
        19,
        0.9,
        path("M5 -12A12 12 0 1 0 12 6A12 12 0 0 1 5 -12", paper),
      );
    else
      sky +=
        dot(sunX, 20, 16, bright, 0.24) +
        dot(sunX, 20, 11.5, paper, 0.95) +
        dot(sunX, 20, 11.5, gold, 0.42);
    if (!fullTitle)
      sky += anim("drift", at(n ? w - 47 : 154, 11, 0.83, birds, 0, 0.82));
    sky += repeat(9, (j) =>
      oval(
        r() * w,
        r() * (fullTitle ? 10 : 24),
        4 + r() * 22,
        0.24 + r() * 0.55,
        paper,
        -3,
        0.14,
      ),
    );
    back +=
      hill(horizon + (fullTitle ? 4 : -6), 9, fullTitle ? 2 : 6, bright, 0.31) +
      hill(horizon + (fullTitle ? 8 : 3), -5, 4, ink, 0.88);
    back += hill(horizon + 8, -10, 5, deep, 0.9);
  }
  if (i === 0) {
    const turret = (x: number, y: number, s: number) =>
      at(
        x,
        y,
        s,
        rect(-5, -28, 10, 30, night) +
          path("M-7 -26L0 -47L7 -26Z", bright) +
          rect(-1, -23, 2, 7, paper) +
          line("M0 -46v-8", deep) +
          path("M0 -54l11 3l-11 2Z", gold),
      );
    near += at(
      n ? w - 40 : w - 24,
      shore,
      0.92,
      turret(-27, 3, 0.59) +
        turret(-13, 2, 0.81) +
        rect(-26, -13, 36, 17, deep) +
        turret(2, 2, 0.55) +
        repeat(4, (j) => rect(-22 + j * 6, -9, 2, 4, gold)),
    );
    near += repeat(8, (j) =>
      pine(w - r() * 75, shore + 5, 0.17 + r() * 0.27, dark, 0.72),
    );
  } else if (i === 1 || i === 7) {
    near += repeat(30, (j) => {
      const height = 5 + r() * 26,
        x = r() * w;
      if (x > 110 && x < w - 65 && height > 15) return "";
      return (
        rect(x, shore - height, 12, height + 18, deep) +
        repeat(4, (t) =>
          rect(
            x + 3 + (t % 2) * 4,
            shore - height + 3 + Math.floor(t / 2) * 5,
            1.8,
            2,
            t % 3 ? bright : gold,
            r() * 0.92,
          ),
        )
      );
    });
    if (i === 1)
      near += at(
        w - 39,
        shore,
        0.92,
        line("M-10 0L0 -56L10 0 M-6 -17L4 -28H-4L6 -17H-6M-3 -36H3", dark, 2) +
          line("M-5 -41H5M0 -56V-63", paper, 1) +
          dot(0, -64, 2, orange) +
          dot(0, -64, 4, orange, 0.25),
      );
    else
      near += at(
        n ? w - 56 : w - 32,
        shore,
        0.78,
        path("M-18 0L-13 -21H12L18 0Z", deep) +
          rect(-13, -32, 25, 11, ink) +
          path("M-17 -33L0 -46L17 -33Z", dark) +
          rect(-9, -30, 18, 6, gold) +
          line("M0 -42v-11", dark, 2),
      );
  } else if (i === 2) {
    for (let j = 0; j < 57; j++) {
      const x = r() * w,
        edge = Math.max(0, (x - w + 60) / 60, 1 - x / 116);
      back += pine(
        x,
        horizon + 6,
        0.09 + r() * 0.31 + edge * 0.68,
        j % 3 ? night : bright,
        0.55,
      );
    }
    near += at(w - 54, shore - 5, 0.84, cottage);
    near += repeat(3, (j) =>
      pine(w - 9 - j * 11, shore + 4, 1.58 - j * 0.37, deep, 1),
    );
    near +=
      pine(5, shore + 4, 1.77, deep, 1) + pine(20, shore + 4, 1.25, night, 1);
    near += anim(
      "plume",
      at(
        w - 49,
        shore - 23,
        1,
        line("M0 0q1 -4 -3 -5q-5 -2 -1 -6q3 -3 -2 -6", paper, 1.35, 0.56),
      ),
    );
  } else if (i === 3) {
    near += at(
      n ? w - 62 : w - 22,
      shore,
      n ? 0.94 : w <= 290 ? 0.4 : 0.58,
      path("M-24 0V-20H24V0ZM-28 -21L0 -33L28 -21Z", deep) +
        path("M-15 -28A15 15 0 0 1 15 -28Z", ink) +
        line("M0 -42v-7M-24 -20h48", paper, 1.4) +
        repeat(6, (j) => rect(-20 + j * 7.5, -17, 3.8, 14, bright, 0.85)) +
        dot(0, -49, 1.8, gold),
    );
  } else if (i === 4) {
    sky += repeat(18, (j) =>
      at(
        r() * w,
        0,
        1,
        path("M0 0h" + (2 + r() * 13) + "l-42 70Z", bright, 0.055),
      ),
    );
    sky += repeat(21, (j) => dot(r() * w, r() * 25, r() * 1.2, paper, 0.55));
    sky += anim(
      "drift",
      repeat(6, (j) =>
        at(
          w - 30 - j * 14,
          10 + Math.sin(j) * 6,
          r() * 0.45 + 0.45,
          path("M-7 0Q-3 -6 5 0L10 -3V3L5 0Q-3 6 -7 0", paper),
          -10,
          0.81,
        ),
      ),
    );
    near += repeat(17, (j) =>
      at(
        j < 9 ? w - (n ? 23 : 0) - r() * 55 : r() * 32,
        shore,
        0.3 + r() * 0.9,
        path(
          "M0 10Q-9 -6 -6 -21T-10 -52Q2 -44 0 -32T4 10",
          j % 3 ? ink : bright,
        ),
        r() * 38 - 18,
        0.72,
      ),
    );
  } else if (i === 5) {
    near += at(
      n ? w - 67 : w - 39,
      shore,
      0.95,
      repeat(3, (j) =>
        at(
          21 * j - 21,
          0,
          0.6 + r() * 0.43,
          path("M-12 0V-22L0 -37L12 -22V0Z", deep) +
            line("M-14 -21L0 -38L14 -21", bright, 2) +
            rect(-2, -22, 4, 5, paper) +
            rect(-8, -12, 6, 9, gold) +
            rect(2, -12, 6, 9, orange),
        ),
      ),
    );
  } else {
    near += repeat(18, (j) => {
      const x = r() * (w - (n ? 18 : 0)),
        s = r() * 0.57 + 0.28;
      if (x > 98 && x < w - 67 && s > 0.58) return "";
      return at(
        x,
        shore + 8,
        s,
        line("M0 0Q-10 -15 0 -36", green, 1.3) +
          oval(-8, -18, 4, 9, green, -48) +
          repeat(6, (t) =>
            at(0, -36, 1, oval(0, -5, 3, 6, j % 2 ? paper : orange), t * 60),
          ) +
          dot(0, -36, 4, gold),
        r() * 40 - 20,
        0.85,
      );
    });
  }
  front += hill(shore, 2, 3, dark, 0.61);
  front += repeat(120, (j) => {
    let x = r() * w,
      y = shore + r() * 13;
    return line(
      "M" + x + " " + y + "l" + (r() * 6 - 3) + " -" + r() * 5,
      j % 7 ? bright : paper,
      0.55,
      0.49,
    );
  });
  return sky + back + near + front;
}
