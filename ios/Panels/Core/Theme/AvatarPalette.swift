import SwiftUI

/// A step of a colour, darkest first (DESIGN.md, "Colour steps").
enum ColourStep { case deep, rest, lit, fill, light }

/// One colour's five steps, each written as CSS writes it: `oklch(L C H)` or sRGB `#rrggbb`.
struct ColourSteps {
    let deep: Color, rest: Color, lit: Color, fill: Color, light: Color
    /// The five steps as written, for a painter that converts them itself (FeltPainter).
    let css: [String]
    init(_ deep: String, _ rest: String, _ lit: String, _ fill: String, _ light: String) {
        (self.deep, self.rest, self.lit, self.fill, self.light) = (Color(css: deep), Color(css: rest), Color(css: lit), Color(css: fill), Color(css: light))
        css = [deep, rest, lit, fill, light]
    }
    /// Page colors only. FeltPainter always reads the original steps.
    /// The light steps mix the fill in OKLab, as in assets/tokens.css.
    var onPaper: Self {
        let fill = css[3]
        let parts = fill.dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        let hue = parts[2] * .pi / 180
        // #fbf9f4 and #15120e in OKLab.
        let paper = (0.98226833, 0.00016466, 0.00694484)
        let shade = (0.18432014, 0.00240036, 0.00898766)
        func mix(_ weight: Double, with base: (Double, Double, Double)) -> String {
            let l = parts[0] * weight + base.0 * (1 - weight)
            let a = parts[1] * cos(hue) * weight + base.1 * (1 - weight)
            let b = parts[1] * sin(hue) * weight + base.2 * (1 - weight)
            return "oklch(\(l) \(hypot(a, b)) \(atan2(b, a) * 180 / .pi))"
        }
        return Self(mix(0.22, with: paper), mix(0.46, with: paper), mix(0.70, with: paper), fill, mix(0.78, with: shade))
    }

    subscript(step: ColourStep) -> Color {
        switch step { case .deep: deep; case .rest: rest; case .lit: lit; case .fill: fill; case .light: light }
    }
}

extension Color {
    /// A CSS colour: `#rrggbb` (sRGB) or `oklch(L C H)`, which becomes Display P3 as CSS Color 4
    /// converts it (OKLab, then XYZ D65, then linear P3, then the sRGB curve P3 shares). Every
    /// Manager colour step lies inside P3, so nothing is clipped.
    init(css: String) {
        if css.hasPrefix("#"), let hex = UInt32(css.dropFirst(), radix: 16) { self.init(hex: hex); return }
        let parts = css.dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        precondition(css.hasPrefix("oklch(") && parts.count == 3, "Unsupported colour \(css)")
        let (lightness, chroma, hue) = (parts[0], parts[1], parts[2] * .pi / 180)
        let (a, b) = (chroma * cos(hue), chroma * sin(hue))
        let l = pow(lightness + 0.3963377773761749 * a + 0.2158037573099136 * b, 3)
        let m = pow(lightness - 0.1055613458156586 * a - 0.0638541728258133 * b, 3)
        let s = pow(lightness - 0.0894841775298119 * a - 1.2914855480194092 * b, 3)
        let x = 1.2268798758459243 * l - 0.5578149944602171 * m + 0.2813910456659647 * s
        let y = -0.0405757452148008 * l + 1.1122868032803170 * m - 0.0717110580655164 * s
        let z = -0.0763729366746601 * l - 0.4214933324022432 * m + 1.5869240198367816 * s
        let linear = [446124.0 / 178915 * x - 333277.0 / 357830 * y - 72051.0 / 178915 * z,
                      -14852.0 / 17905 * x + 63121.0 / 35810 * y + 423.0 / 17905 * z,
                      11844.0 / 330415 * x - 50337.0 / 660830 * y + 316169.0 / 330415 * z]
        let encoded = linear.map { $0 <= 0.0031308 ? 12.92 * $0 : 1.055 * pow($0, 1 / 2.4) - 0.055 }
        self.init(.displayP3, red: encoded[0], green: encoded[1], blue: encoded[2], opacity: 1)
    }
    init(hex: UInt32) { self.init(.sRGB, red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1) }
}

enum AvatarPalette {
    /// The thirteen numbered colours (--colour-1-* to --colour-13-* in assets/tokens.css), each with
    /// its five steps (DESIGN.md, "Colour steps"): deep, rest, lit, fill and light. Written as the
    /// tokens write them and drawn in Display P3, as the web draws them.
    /// web/tests/manager-colours.test.ts checks the copy.
    static let managerColours: [ColourSteps] = [
        ColourSteps("oklch(0.264 0.0945 0.5)", "oklch(0.330 0.1210 1.6)", "oklch(0.410 0.1542 2.8)", "oklch(0.520 0.2006 4.0)", "oklch(0.710 0.2102 6.0)"), // pink
        ColourSteps("#370b12", "oklch(0.330 0.1084 17.7)", "oklch(0.410 0.1465 20.0)", "oklch(0.520 0.2010 22.3)", "oklch(0.710 0.1976 24.3)"), // crimson
        ColourSteps("oklch(0.256 0.0696 49.0)", "oklch(0.330 0.0718 47.7)", "oklch(0.410 0.1008 46.3)", "oklch(0.520 0.1435 45.0)", "oklch(0.710 0.1897 47.0)"), // orange
        ColourSteps("oklch(0.240 0.0620 170.0)", "oklch(0.330 0.0679 172.0)", "oklch(0.410 0.0883 172.0)", "oklch(0.520 0.1169 172.0)", "oklch(0.710 0.1563 174.0)"), // viridian
        ColourSteps("#072b37", "oklch(0.330 0.0609 226.4)", "oklch(0.410 0.0832 228.0)", "oklch(0.520 0.1156 229.6)", "oklch(0.710 0.1612 231.6)"), // blue
        ColourSteps("oklch(0.255 0.1384 263.9)", "oklch(0.330 0.1820 265.2)", "oklch(0.410 0.2300 266.4)", "oklch(0.520 0.2432 267.7)", "oklch(0.710 0.1388 269.7)"), // cobalt
        ColourSteps("oklch(0.250 0.1180 282.8)", "oklch(0.330 0.1595 283.5)", "oklch(0.410 0.2029 284.3)", "oklch(0.520 0.2564 285.0)", "oklch(0.710 0.1477 287.0)"), // violet
        ColourSteps("oklch(0.250 0.0858 128.0)", "oklch(0.330 0.0875 132.6)", "oklch(0.410 0.1215 137.3)", "oklch(0.520 0.1749 141.9)", "oklch(0.710 0.2505 143.9)"), // leaf
        ColourSteps("oklch(0.273 0.1135 311.7)", "oklch(0.330 0.1403 313.8)", "oklch(0.410 0.1779 315.9)", "oklch(0.520 0.2303 318.0)", "oklch(0.710 0.2316 320.0)"), // magenta
        ColourSteps("oklch(0.238 0.0745 338.0)", "oklch(0.330 0.1132 340.7)", "oklch(0.410 0.1528 343.3)", "oklch(0.520 0.2092 346.0)", "oklch(0.710 0.2486 348.0)"), // rose
        ColourSteps("oklch(0.248 0.0708 247.9)", "oklch(0.330 0.0807 248.2)", "oklch(0.410 0.1118 248.4)", "oklch(0.520 0.1567 248.7)", "oklch(0.710 0.1443 250.7)"), // azure
        ColourSteps("oklch(0.230 0.0343 55.0)", "oklch(0.330 0.0390 55.0)", "oklch(0.410 0.0503 55.0)", "oklch(0.520 0.0661 55.0)", "oklch(0.710 0.0882 57.0)"), // chocolate
        ColourSteps("oklch(0.242 0.0835 300.8)", "oklch(0.330 0.1274 301.2)", "oklch(0.410 0.1752 301.6)", "oklch(0.520 0.2438 302.0)", "oklch(0.710 0.1741 304.0)"), // purple
    ]
    /// Gold and steel, which only the Chief can take; steel is its default (--colour-gold-* and
    /// --colour-steel-*).
    static let gold = ColourSteps("oklch(0.300 0.0499 86.0)", "oklch(0.330 0.0586 86.7)", "oklch(0.410 0.0775 87.3)", "oklch(0.520 0.1044 88.0)", "oklch(0.710 0.1425 90.0)")
    static let steel = ColourSteps("oklch(0.264 0.0523 259.0)", "oklch(0.330 0.0614 257.7)", "oklch(0.410 0.0724 256.3)", "oklch(0.520 0.0877 255.0)", "oklch(0.710 0.0662 257.0)")
    /// Every avatar colour, in the order of AVATAR_COLOURS in server/managers/logic/avatar.ts.
    static let avatarColours = managerColours + [gold, steel]
}
