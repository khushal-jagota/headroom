// Shared by the sidebar and the iPhone app. Keep the generator independent of the DOM.
// A character selects a composition and a fixed seed. The seed retains each approved print's details.
const seeds = {
  wizard: 0,
  headphones: 1,
  toadstool: 2,
  diver: 4,
  daisy: 6,
  officer: 8,
  orbit: 12,
  jester: 21,
  ghost: 40,
  terminal: 44,
  centurion: 48,
  wings: 50,
  painter: 51,
  kettle: 54,
  director: 56,
  press: 58,
  flare: 59,
  racer: 71,
};
/** @param {number} w @param {number} h @param {keyof typeof seeds} character */
export default function scene(w, h, character, stacked = w < 240) {
  if (!Object.prototype.hasOwnProperty.call(seeds, character)) return "";
  const i = seeds[character];
  /** @param {string} n */
  const V = (n) => "var(--" + n + ")";
  const [bright, ink, deep, dark, night, gold, orange, green, paper] = [
    "gleam",
    "ink",
    "depth",
    "shadow",
    "dusk",
    "honey",
    "coral",
    "aqua",
    "cream",
  ].map(V);
  /** @param {number} n @param {(index:number)=>string} f */
  const repeat = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
  /** @param {number} seed */
  const rand = (seed) => () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  /** @param {number} w @param {number} h @param {string} s */
  const svg = (w, h, s) =>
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
  /** @param {string} t @param {string} body */
  const g = (t, body, a = 1, cl = "") =>
    '<g opacity="' +
    a +
    '" class="' +
    cl +
    '" transform="' +
    t +
    '">' +
    body +
    "</g>";
  /** @param {number} x @param {number} y @param {number} s @param {string} body */
  const at = (x, y, s, body, r = 0, a = 1) =>
    g(
      "translate(" + x + " " + y + ") rotate(" + r + ") scale(" + s + ")",
      body,
      a,
    );
  /** @param {string} cl @param {string} body */
  const anim = (cl, body) => g("", body, 1, cl);
  /** @param {string} d @param {string} c */
  const path = (d, c, o = 1) =>
    '<path d="' + d + '" fill="' + c + '" opacity="' + o + '"/>';
  /** @param {string} d @param {string} c */
  const line = (d, c, w = 1, o = 1) =>
    '<path d="' +
    d +
    '" fill="none" stroke="' +
    c +
    '" stroke-width="' +
    w +
    '" opacity="' +
    o +
    '" stroke-linecap="round" stroke-linejoin="round"/>';
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {string} c */
  const rect = (x, y, w, h, c, a = 1) =>
    path("M" + x + " " + y + "h" + w + "v" + h + "h-" + w + "Z", c, a);
  /** @param {number} x @param {number} y @param {number} r @param {string} c */
  const dot = (x, y, r, c, a = 1) =>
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
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {string} c */
  const oval = (x, y, w, h, c, r = 0, a = 1) =>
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
  /** @param {number} x @param {number} y @param {number} s @param {string} c */
  const star = (x, y, s, c, a = 1) =>
    at(
      x,
      y,
      s,
      path("M0 -6Q.6 -.8 4 0Q.6 .8 0 6Q-.6 .8 -4 0Q-.6 -.8 0 -6", c),
      0,
      a,
    );

  const n = stacked,
    r = rand(i * 633 + 183),
    horizon = n ? 70 : h - 12;
  const wide = w > 290;
  const shore = n ? 79 : h - 3;
  const sunX = n ? w - 98 : wide ? 95 : 78;
  let sky = "",
    back = "",
    near = "",
    front = "";
  const stars = repeat(Math.floor(w / 10), (j) => {
    let x = r() * w,
      y = r() * (n ? 60 : 21);
    return j % 8
      ? dot(x, y, r() * 0.82 + 0.22, paper, 0.2 + r() * 0.55)
      : star(x, y, 0.38 + r() * 0.36, paper, 0.82);
  });
  const gull = path("M-6 -2Q-1 -2 0 0Q3 -3 7 -2Q3 -1 0 2Q-1 0 -6 -2", paper);
  const birds =
    at(-3, 0, 0.74, gull, -9) +
    at(-14, 6, 0.45, gull, 12) +
    at(9, -3, 0.5, gull, 8);
  /** @param {number} x @param {number} y @param {number} s @param {string} c @param {number} a */
  const pine = (x, y, s, c, a) => {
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
  /** @param {number} y @param {number} slope @param {number} amp @param {string} c @param {number} alpha */
  const hill = (y, slope, amp, c, alpha) => {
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
  if (i > 7) {
    const j = i - 7,
      Y = n ? 77 : h - 8,
      X = w - (j === 1 ? (n ? 62 : 44) : n ? 54 : 36),
      S = n ? 0.91 : w > 290 ? 1 : 0.86;
    const P = path,
      L = line,
      D = dot,
      E = oval,
      R = rect,
      F = repeat,
      T = at;
    const b = bright,
      k = ink,
      d = deep,
      z = dark,
      l = paper,
      m = gold;
    /** @type {Record<number, number>} */
    const scales = {
      1: 1,
      5: 0.72,
      14: 0.65,
      64: 0.71,
      33: 0.78,
      37: 0.69,
      41: 0.73,
      43: 0.8,
      44: 0.72,
      47: 0.67,
      49: 0.76,
      51: 0.68,
      52: 0.69,
    };
    const amount = scales[j];
    /** @param {string} body */
    const place = (body, x = 0, y = 0, s = 1, a = 0) =>
      T(X + x, Y + y, S * s * amount, body, a);
    /** @param {number} x @param {number} y */
    const glint = (x, y, s = 1) =>
      star(x, y, s, l, 0.85) + D(x, y, 5 * s, l, 0.13);
    /** @param {number} x @param {number} y */
    const mist = (x, y, s = 1) =>
      T(
        x,
        y,
        s,
        P(
          "M-34 2Q-33 -2 -22 -2Q-20 -9 -12 -6Q-3 -23 10 -9Q18 -11 21 -4Q32 -4 35 1Q11 3 -34 2",
          b,
          0.38,
        ) + E(11, 5, 14, 0.8, l, 0, 0.24),
      );
    /** @param {number} x @param {number} y */
    const moon = (x, y, s = 1) =>
      D(x, y, s * 17, b, 0.16) +
      D(x, y, 12 * s, l, 0.82) +
      D(x - 3 * s, y - 3 * s, 2.4 * s, k, 0.29) +
      D(x + 3 * s, y + 4 * s, 3.8 * s, k, 0.34);
    /** @param {number} x @param {number} y */
    const flag = (x, y, s = 1) =>
      T(
        x,
        y,
        s,
        L("M0 0V-18", k, 1.5) + P("M0 -18Q9 -21 16 -16Q12 -17 9 -13L0 -12Z", m),
      );
    /** @param {number} x @param {number} y */
    const grass = (x, y, s = 1) =>
      T(
        x,
        y,
        s,
        F(5, (t) =>
          T(
            0,
            0,
            r() * 0.6 + 0.5,
            P("M0 2Q-4 -5 1 -16Q0 -7 2 2", t % 2 ? d : k),
            t * 22 - 44,
          ),
        ),
      );
    /** @param {string} body */
    const cloud = (body) => anim("drift", body);
    /** @param {number} x @param {number} y @param {number} count */
    const pane = (x, y, count, height = 2) =>
      F(count, (t) => R(x + t * 5, y, 2.4, height, m, 0.79));
    const checks = F(24, (t) =>
      R(
        (t % 6) * 4,
        Math.floor(t / 6) * 4,
        4,
        4,
        (t + Math.floor(t / 6)) % 2 ? d : l,
      ),
    );
    const checkFlag = L("M0 5V-49", k, 2.35) + T(0.5, -48, 1, checks);
    /** @param {number} x @param {number} y @param {number} s */
    const cloudbank = (x, y, s) =>
      T(
        x,
        y,
        s,
        P(
          "M-63 2Q-57 -10 -40 -9Q-41 -26 -22 -23Q-10 -44 9 -26Q21 -29 25 -15Q46 -22 47 -8Q67 -10 69 2Z",
          k,
        ) +
          P(
            "M-41 -10Q-39 -25 -22 -23Q-7 -45 11 -23Q-11 -33 -17 -16Q-34 -21 -41 -10Z",
            l,
            0.6,
          ),
      );
    const water = character === "officer";
    sky = stars;
    let motif = "",
      underneath = "",
      over = "";
    if (water) {
      back = hill(Y - 9, 3, 4, k, 0.48) + hill(Y - 5, 0, 0.4, d, 0.73);
      front = F(45, () =>
        E(
          r() * w,
          Y - 4 + r() * 12,
          1 + r() * 10,
          0.25 + r() * 0.65,
          r() > 0.18 ? b : l,
          0,
          0.32,
        ),
      );
    } else {
      back =
        hill(Y - 8, ((j % 4) - 1.6) * 6, 3 + (j % 5), k, 0.45) +
        hill(Y - 1, j % 2 ? -8 : 7, 3, d, 0.81);
      front =
        hill(Y + 5, 3, 3, z, 0.72) +
        F(88, () => {
          let x = r() * w,
            y = Y + 3 + r() * 8;
          return L(
            "M" + x + " " + y + "l" + (r() * 5 - 2) + " -" + r() * 5,
            b,
            0.72,
            0.56,
          );
        });
    }

    switch (character) {
      case "officer": // Lighthouse
        sky +=
          moon(n ? 107 : 103, 22, 0.86) + cloud(T(X - 32, 21, 0.78, birds));
        underneath = place(
          P("M-121 10Q-45 0 -27 -12L-14 -14L-5 -19L30 -22L86 -37V10Z", z) +
            P("M-69 7L-21 -10L-26 -5L-9 -11L-13 -3L12 -7L2 8Z", k, 0.72),
        );
        motif =
          P("M-4 -59L-197 -78L-191 -50Z", l, 0.23) +
          P("M6 -59L70 -49V-69Z", m, 0.19) +
          P("M-12 -14L-6 -54H6L12 -16Z", l) +
          L("M-12 -14L-6 -54H6L12 -16", b, 1.3) +
          P("M-8 -43L7 -49L8 -40L-10 -33ZM-10 -25L10 -33L11 -25L-12 -17Z", d) +
          R(-9, -64, 18, 11, z) +
          R(-6, -62, 12, 7, m) +
          D(0, -59, 10, m, 0.19) +
          P("M-12 -64L0 -73L12 -64Z", k) +
          L("M-12 -53H12M0 -74V-77", z, 2) +
          T(23, -17, 0.74, cottage);
        over = place(
          P(
            "M-75 0Q-55 -7 -50 -3Q-42 -12 -35 -6Q-42 -7 -41 -3L-30 -1Z",
            l,
            0.7,
          ),
        );
        break;
      case "orbit": // Sky Atlas
        sky +=
          F(7, (t) => glint(14 + t * 39, 9 + Math.sin(4 * t) * 6, 0.8)) +
          cloud(
            T(
              X,
              Y - 2,
              n ? 0.86 : 1,
              L("M-139 -59L-85 -73L-67 -60L-52 -71", b, 0.8, 0.58) +
                F(4, (t) =>
                  glint(
                    [-139, -85, -67, -52][t],
                    [-59, -73, -60, -71][t],
                    0.78,
                  ),
                ),
            ),
          );
        underneath = place(P("M-175 11Q-50 3 -22 -20L72 -33L103 -34V11Z", z));
        motif =
          R(-24, -35, 48, 20, k) +
          P("M-24 -35A24 24 0 0 1 24 -35Z", b) +
          P("M-24 -35Q-22 -53 -2 -59Q-18 -45 0 -35Z", l, 0.72) +
          L("M-26 -35H26M-27 -30H27", z, 2) +
          T(
            -4,
            -49,
            1,
            R(-36, -5, 40, 10, d) + R(-37, -8, 6, 16, m) + R(-10, -7, 4, 14, l),
            36,
          ) +
          F(5, (t) => R(-19 + 9 * t, -27, 4, 7, m)) +
          T(31, -19, 0.6, pine(0, 0, 1, z, 1));
        break;
      case "jester": // Ferris wheel
        sky += cloud(mist(155, 19, 0.62));
        underneath = place(
          F(10, (t) =>
            T(
              t * 33 - 220,
              3,
              0.65 + r() * 0.39,
              P("M-18 0V-12L0 -29L18 -12V0Z", d) +
                P("M-19 -12L0 -29L19 -12Z", k) +
                R(-9, -9, 19, 6, m),
            ),
          ),
        );
        motif = T(
          0,
          -39,
          1,
          F(12, (t) =>
            T(
              0,
              0,
              1,
              L("M0 0V-29L14.5 -25.1", b, 1.45) +
                D(0, -29, 2, l) +
                T(
                  0,
                  -29,
                  1,
                  P("M-5 4H5L3 10H-3Z", m) + L("M-5 4L0 0L5 4", k, 1.5),
                  -30 * t,
                ),
              30 * t,
            ),
          ) +
            L("M-16 40L0 0L16 40", z, 4) +
            L("M-16 40L0 0L16 40", k, 1.4) +
            D(0, 0, 6, l) +
            D(0, 0, 3, d),
        );
        over = place(
          F(8, (t) =>
            T(
              t * 15 - 60,
              4 + r() * 3,
              1,
              D(0, -8, 8, d) + R(-3, -8, 6, 13, d),
            ),
          ),
        );
        break;
      case "ghost": // Ghost · House
        sky +=
          T(
            n ? 94 : 104,
            17,
            0.67,
            P("M5 -12A12 12 0 1 0 12 6A12 12 0 0 1 5 -12", l, 0.8),
          ) +
          cloud(mist(X - 33, 21, 0.56) + mist(151, 16, 0.58)) +
          mist(X - 4, Y - 33, 0.98);
        underneath = place(
          P("M-110 11Q-26 -13 7 -11Q31 -11 61 -4L99 3V11Z", z) +
            L(
              "M-32 -8L-35 -31L-30 -44M-34 -25L-44 -33V-39M-34 -30L-25 -37M-42 -32L-50 -31",
              d,
              2.4,
            ),
        );
        motif = T(
          5,
          -10,
          1,
          P(
            "M-24 0L-21 -23L-26 -23L-16 -38L-7 -28V-38H-11L1 -61L12 -37H8V-26L19 -41L29 -23L24 -24L26 0Z",
            z,
          ) +
            R(-2, -36, 5, 8, m) +
            R(-18, -21, 5, 6, m) +
            R(14, -21, 5, 6, m) +
            P("M-4 0V-12Q0 -20 5 -12V0Z", k) +
            L(
              "M-22 0L-21 -23L-26 -23L-16 -38L-8 -28V-38H-11L1 -61L12 -37H8V-26L19 -41L29 -23L24 -24L26 0",
              k,
              1.9,
            ),
          -5,
        );
        over = cloud(
          place(
            F(7, (t) => E(-29 + r() * 54, -9 + r() * 12, 18, 0.9, l, -5, 0.34)),
          ),
        );
        break;
      case "terminal": // Terminal · Array
        sky +=
          F(4, (t) => glint(t * 40 + 108, 9 + (t % 2) * 6, 0.8)) +
          cloud(
            T(
              X - 36,
              15,
              0.65,
              R(-5, -4, 10, 8, l) +
                R(-18, -3, 11, 6, k) +
                R(7, -3, 11, 6, k) +
                L("M-16 0H16M0 0V10", b, 1.3),
              -21,
            ),
          );
        underneath = place(
          P("M-250 7Q-184 -35 -129 -6Q-10 -25 68 -11L102 -8V8Z", k, 0.6),
        );
        {
          const dish =
            P("M-15 0L-3 -28L2 -28L15 0Z", d) +
            L("M-9 -6L1 -20L8 -6Z", k, 1.8) +
            T(
              -1,
              -30,
              1,
              P("M-28 -10Q0 30 28 -10Z", b) +
                L("M-28 -10H28M-14 -10L0 -29L14 -10", z, 1.7) +
                D(0, -29, 3, l),
              36,
            ) +
            D(0, -22, 4, z);
          motif =
            T(3, -2, 1.09, dish) +
            T(-38, 1, 0.56, dish) +
            T(-65, -6, 0.3, dish);
        }
        over = place(R(-25, -5, 50, 12, z) + pane(-17, -3, 7));
        break;
      case "centurion": // Centurion · Arena
        sky += cloud(T(117, 16, 0.91, birds));
        underneath = place(
          F(8, (t) =>
            T(
              51 - t * 27,
              -3 + r() * 8,
              r() * 0.58 + 0.45,
              E(0, -19, 5, 14, k) + R(-1, -18, 2, 21, d),
            ),
          ),
        );
        {
          const arch = P("M-4 0V-7Q0 -15 4 -7V0Z", d);
          motif = T(
            1,
            -6,
            1,
            P("M-40 2V-28Q-23 -34 -14 -33V-44Q10 -49 35 -42V2Q3 10 -40 2Z", b) +
              F(3, (t) =>
                F(7, (q) =>
                  t === 2 && q <= 1
                    ? ""
                    : T(
                        -31 + 10 * q,
                        1 - 15 * t - Math.pow(q - 3, 2) * 0.39,
                        0.86,
                        arch,
                      ),
                ),
              ) +
              L(
                "M-39 -17Q-5 -11 35 -17M-14 -30Q15 -32 35 -27M-14 -45Q19 -50 35 -43",
                z,
                1.7,
              ),
          );
        }
        over = place(
          P("M-99 10Q-43 -17 -10 -3Q23 3 65 -9L99 -12V10Z", d) +
            F(5, (t) => grass(38 - t * 6, 5, 0.9)),
        );
        break;
      case "wings": // Wings · Cloud temple
        sky += F(8, (t) => glint(75 + t * 25, 10 + (t % 3) * 6, 0.5));
        underneath = place(
          cloudbank(-135, 4, 0.59) +
            cloudbank(34, -25, 1.05) +
            cloudbank(-32, -12, 0.74),
        );
        motif = T(
          0,
          -26,
          1,
          P("M-31 -28L0 -48L31 -28Z", d) +
            P("M-21 -31L0 -43L21 -31Z", b) +
            R(-27, -27, 54, 4, l) +
            F(
              6,
              (t) =>
                R(-25 + t * 9, -24, 5, 25, l) + R(-26 + t * 9, -24, 7, 3, d),
            ) +
            R(-29, -3, 58, 4, d) +
            R(-33, 1, 66, 4, b),
        );
        over = cloud(
          place(
            cloudbank(-27, 4, 0.98) +
              cloudbank(39, 7, 1.22) +
              T(-41, -55, 0.76, birds),
          ),
        );
        break;
      case "painter": // A canvas in the field
        sky += cloud(T(X - 6, 13, 0.67, birds));
        underneath = place(
          F(10, (t) => grass(60 - t * 12, 6, r() * 0.77 + 0.5)),
        );
        motif =
          L("M-16 0L0 -49L17 0M0 -55V-1M-20 -13H20", k, 3) +
          R(-18, -45, 36, 29, d) +
          R(-16, -43, 32, 25, l) +
          D(7, -37, 4, k) +
          P("M-16 -23L-6 -37L4 -25L8 -31L16 -23V-18H-16Z", k) +
          P("M-16 -20L-7 -26L11 -18H-16Z", d) +
          L("M-17 -46H17M-17 -16H17", b, 1.3) +
          T(
            23,
            -1,
            1,
            R(-5, -10, 11, 11, d) +
              L("M-2 -8L-5 -19M1 -6L4 -22M3 -6L9 -16", b, 1.4),
          );
        break;
      case "kettle": // Pagoda
        sky += cloud(mist(122, 18, 0.59));
        underneath = place(
          P("M-125 9Q-41 -9 24 -7L79 -21L102 -20V10Z", d) +
            F(4, (t) => pine(55 - t * 8, 2, 1.27 - t * 0.19, k, 0.88)),
        );
        motif =
          R(-11, -37, 22, 37, d) +
          L("M0 -37V-67", k, 2) +
          D(0, -67, 2, m) +
          F(3, (t) =>
            T(
              0,
              -6 - t * 16,
              1 - t * 0.18,
              R(-16, -11, 32, 12, d) +
                pane(-11, -9, 5, 6) +
                P("M-28 -16Q-12 -14 0 -29Q12 -14 28 -16L20 -10H-20Z", z) +
                L("M-28 -16Q-12 -14 0 -29Q12 -14 28 -16", b, 1.6),
            ),
          );
        break;
      case "director": // Camera on a ridge
        sky += cloud(mist(145, 13, 0.52));
        underneath = place(
          P("M-159 9Q-55 -17 22 -6L80 -18L106 -17V11Z", k, 0.68) +
            P("M-11 -41L-118 -56L-112 -16Z", m, 0.12),
        );
        motif = T(
          3,
          -1,
          1,
          L("M-14 0L0 -26L14 0M0 -24V0", d, 3) +
            R(-12, -44, 27, 19, d) +
            P("M-12 -38L-24 -44V-25L-12 -31Z", b) +
            F(2, (t) =>
              T(
                -7 + 17 * t,
                -51,
                1,
                D(0, 0, 9, k) + F(5, (f) => T(0, 0, 1, D(0, -5, 2, d), 72 * f)),
              ),
            ) +
            R(-7, -40, 15, 3, k) +
            L("M15 -38H21V-31", b, 2),
        );
        break;
      case "press": // Bicycle and a bundle of papers
        sky += cloud(
          mist(121, 15, 0.55) +
            place(
              F(3, (t) =>
                T(
                  -16 - t * 20,
                  -47 - t * 5,
                  0.65 - t * 0.1,
                  R(-8, -6, 16, 12, l) +
                    R(-6, -4, 4, 5, d) +
                    L("M0 -4H6M0 -2H6M-6 3H6", k),
                  t * 24 - 20,
                ),
              ),
            ),
        );
        underneath = place(
          F(5, (t) =>
            T(
              44 - t * 18,
              1,
              0.76 + r() * 0.26,
              R(-1, -17, 3, 20, d) + E(0, -23, 8, 14, k),
            ),
          ),
        );
        motif =
          F(2, (t) =>
            T(
              -20 + 40 * t,
              -12,
              1,
              D(0, 0, 13, b) +
                D(0, 0, 11, d) +
                F(5, (q) => T(0, 0, 1, L("M0 -10V10", k, 0.9), 36 * q)),
            ),
          ) +
          L(
            "M-20 -12L-9 -32H13L0 -12H-20M0 -12L-11 -38M-16 -38H-7M20 -12L10 -43H18",
            l,
            2.1,
          ) +
          R(-31, -34, 15, 8, d) +
          R(-29, -38, 12, 5, m) +
          L("M-25 -39V-27", k, 1.8);
        break;
      case "flare": // Daybreak across the fields
        sky =
          cloud(mist(140, 12, 0.48) + T(X - 17, 19, 0.65, birds)) +
          F(9, (t) =>
            T(64, 43, 1, P("M0 0L88 -6L92 3Z", b, 0.13), t * 16 - 68),
          );
        underneath = place(
          P("M-179 11Q-80 -23 -40 -11L54 -7V11Z", k, 0.78) +
            F(11, (t) => T(-65 - t * 10, 8, 1, L("M0 0L41 -18", d, 3.8))) +
            F(5, (t) =>
              T(
                43 - t * 7,
                5,
                0.4 + r() * 0.47,
                R(-2, -27, 4, 29, d) + E(0, -25, 4, 17, k),
              ),
            ),
        );
        motif =
          P("M-15 2L-10 -33H10L15 2Z", d) +
          P("M-14 -32L0 -44L14 -32Z", b) +
          R(-3, -10, 6, 12, k) +
          R(-5, -23, 4, 6, m) +
          R(3, -23, 4, 6, m) +
          F(4, (t) =>
            T(
              0,
              -35,
              1,
              L("M0 0V-29", z, 2) +
                P("M0 -10H7V-29H0Z", l, 0.91) +
                L("M0 -16H7M0 -22H7", k, 1),
              t * 90 + 34,
            ),
          ) +
          D(0, -35, 3, z);
        break;
      case "racer": {
        // White edges and alternating kerb blocks follow the same road.
        const end = n ? Y + 5 : h + 1,
          top = Y - 19,
          height = end - top;
        /** @param {number} t */
        const center = (t) => w - (n ? 92 : 93) - 35 * t;
        /** @param {number} t */
        const half = (t) => 7 + 13 * t + 24 * t * t;
        /** @param {number} t @param {number} side */
        const pt = (t, side, extra = 0) => [
          center(t) + side * (half(t) + extra),
          top + t * height,
        ];
        /** @param {number[]} xy */
        const coord = (xy) => xy.map((x) => +x.toFixed(2)).join(" ");
        /** @param {number} side @param {number} t0 @param {number} t1 @param {(t:number)=>number} outer @param {(t:number)=>number} inner @param {string} fill */
        const strip = (side, t0, t1, outer, inner, fill, a = 1) => {
          /** @param {number} a @param {number} b @param {(t:number)=>number} off */
          const arc = (a, b, off) =>
            F(11, (q) => {
              const t = a + ((b - a) * q) / 10;
              return "L" + coord(pt(t, side, off(t)));
            });
          return P(
            "M" + arc(t0, t1, outer).slice(1) + arc(t1, t0, inner) + "Z",
            fill,
            a,
          );
        };
        const asphalt =
          "M" +
          F(41, (t) => "L" + coord(pt(t / 40, -1))).slice(1) +
          F(41, (t) => "L" + coord(pt(1 - t / 40, 1))) +
          "Z";
        /** @param {number} side */
        const curb = (side) =>
          strip(
            side,
            0,
            1,
            (t) => 2 + t * 9,
            (t) => 0,
            d,
          ) +
          F(7, (q) =>
            strip(
              side,
              Math.pow(q / 7, 1.38),
              Math.pow((q + 0.5) / 7, 1.38),
              (t) => 2 + t * 9,
              (t) => 0,
              l,
              0.83,
            ),
          );
        /** @param {number} side */
        const edge = (side) =>
          L(
            "M" + F(41, (t) => "L" + coord(pt(t / 40, side, -0.3))).slice(1),
            b,
            0.78,
          );
        sky += cloud(mist(116, 16, 0.69) + mist(w - 22, 14, 0.62));
        back = hill(top + 2, 1, 2, k, 0.42) + hill(top + 4, -3, 2, k, 0.65);
        const flags = T(
          w - (n ? 43 : 32),
          top + 7,
          n ? 0.65 : 0.72,
          T(-2, -3, 1, checkFlag, 15) +
            T(3, -3, 0.97, checkFlag, -33) +
            D(1, -4, 2, m),
        );
        const stand = T(
          w - 156,
          top + 1,
          0.78,
          P("M-72 0V-6L-7 -10L0 0Z", k) +
            L("M-76 -7L-5 -12", b, 1.4) +
            F(8, (t) => R(-69 + t * 8, -5 - t * 0.45, 3, 2, d)),
        );
        const finish = F(2, (t) =>
          F(10, (q) => {
            /** @param {number} t @param {number} q */
            const f = (t, q) => {
              let r = 0.55 + t * 0.085;
              return coord([
                center(r) + half(r) * (q / 5 - 1),
                top + r * height,
              ]);
            };
            return P(
              "M" +
                f(t, q) +
                "L" +
                f(t, q + 1) +
                "L" +
                f(t + 1, q + 1) +
                "L" +
                f(t + 1, q) +
                "Z",
              (t + q) % 2 ? z : l,
            );
          }),
        );
        const distance = T(
          center(0),
          top,
          1,
          P("M-7 0L4 -6L8 -6L7 0Z", z) + L("M-7 0L4 -6M7 0L8 -6", b, 0.56),
        );
        const rails = T(
          center(0) + 18,
          top + 2,
          1,
          P("M0 -3L90 -6V-2L0 -1Z", k) +
            L("M0 -3L90 -6", b, 1, 0.67) +
            F(9, (t) => R(4 + t * 10, -3 - t * 0.33, 3, 3, d)),
        );
        const course =
          rails +
          distance +
          P(asphalt, z) +
          curb(-1) +
          curb(1) +
          edge(-1) +
          edge(1) +
          finish;
        const low = n ? hill(Y + 3, 0, 1.5, d, 0.83) : "";
        return svg(w, h, sky + back + stand + course + flags + low);
      }
    }
    return svg(w, h, sky + back + underneath + place(motif) + over + front);
  }

  if (i !== 4) {
    sky += stars;
    if (i === 1)
      sky += at(
        sunX,
        19,
        0.9,
        path("M5 -12A12 12 0 1 0 12 6A12 12 0 0 1 5 -12", paper),
      );
    sky += anim("drift", at(n ? w - 47 : 154, 11, 0.83, birds, 0, 0.82));
    sky += repeat(9, (j) =>
      oval(r() * w, r() * 24, 4 + r() * 22, 0.24 + r() * 0.55, paper, -3, 0.14),
    );
    back +=
      hill(horizon - 6, 9, 6, bright, 0.31) +
      hill(horizon + 3, -5, 4, ink, 0.88);
    back += hill(horizon + 8, -10, 5, deep, 0.9);
  }
  if (i === 0) {
    /** @param {number} x @param {number} y @param {number} s */
    const turret = (x, y, s) =>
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
      n ? w - 40 : w - 27,
      shore,
      1.14,
      turret(-27, 3, 0.59) +
        turret(-13, 2, 0.81) +
        rect(-26, -13, 36, 17, deep) +
        turret(2, 2, 0.55) +
        repeat(4, (j) => rect(-22 + j * 6, -9, 2, 4, gold)),
    );
    near += repeat(8, (j) =>
      pine(w - r() * 75, shore + 5, 0.17 + r() * 0.27, dark, 0.72),
    );
  } else if (i === 1) {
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
    near += at(
      w - 39,
      shore,
      0.92,
      line("M-10 0L0 -56L10 0 M-6 -17L4 -28H-4L6 -17H-6M-3 -36H3", dark, 2) +
        line("M-5 -41H5M0 -56V-63", paper, 1) +
        dot(0, -64, 2, orange) +
        dot(0, -64, 4, orange, 0.25),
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
          "M0 10Q-9 -6 -6 -21Q-3 -36 -10 -52Q2 -44 0 -32Q-2 -20 4 10",
          j % 3 ? ink : bright,
        ),
        r() * 38 - 18,
        0.72,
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
  return svg(w, h, sky + back + near + front);
}
