import CoreGraphics
import Foundation

/// Felt 2 on the phone: paints one avatar, at rest, into a bitmap. It is a port of
/// web/src/lib/avatars/felt.ts at its resting pose (the phone's avatars are still), and it
/// reads the same 19 artwork files, bundled from web/src/lib/avatars/felt. Each file is
/// zlib-deflated; inflated, it is four 344 × 344 planes: R, G, B, then coverage. Green and
/// red keyed pixels take the owner's colour and its accent; the eyes are drawn from fixed
/// geometry. One unit square is 100 × 100. Like the web canvas, it paints in sRGB.
final class FeltPainter: @unchecked Sendable {
    static let shared = FeltPainter()

    /// Where a painted avatar sits. It decides the detail: the eyes tiles show a close crop,
    /// and the editor tiles and title draw the spiral at its middle detail.
    enum Role: Sendable { case mini, settled, still, head, hero, choice, eyes }

    /// The colour step a sidebar avatar's felt shadows take: rest, or lit while its name is lit.
    enum MarkStep: Int, Sendable { case rest = 1, lit = 2 }

    /// The painted form of an avatar: catalog indices, the colour index (0–12 are colour-1 to
    /// colour-13, 13 is gold and 14 is steel) and, in the sidebar, its mark step.
    struct Look: Hashable, Sendable {
        let character: Int, eyes: Int, colour: Int
        var markStep: MarkStep? = nil
        init(character: Int, eyes: Int, colour: Int, markStep: MarkStep? = nil) {
            (self.character, self.eyes, self.colour, self.markStep) = (character, eyes, colour, markStep)
        }
        init(_ avatar: Avatar, colour: String, markStep: MarkStep? = nil) {
            self.init(character: AvatarCatalog.characters.firstIndex(of: avatar.character) ?? 0,
                      eyes: AvatarCatalog.eyes.firstIndex(of: avatar.eyes) ?? 0, colour: Self.colourIndex(colour), markStep: markStep)
        }
        init(_ look: AvatarLook, markStep: MarkStep? = nil) { self.init(look.avatar, colour: look.colour, markStep: markStep) }
        /// The colour index of a colour family, such as "colour-3" or "colour-gold".
        static func colourIndex(_ family: String?) -> Int { family.flatMap { AvatarCatalog.colours.firstIndex(of: $0) } ?? 0 }
        /// The key of a painting: every field that changes its pixels.
        var key: String { "\(character).\(eyes).\(colour).\(markStep?.rawValue ?? 0)" }
    }
    static let gold = 13

    /// The pixel size of a bitmap for a displayed size: the full cutout above 80 points, else
    /// 2–3× the device, as the web's canvasPixels.
    static func pixels(_ points: CGFloat, scale: CGFloat) -> Int {
        points > 80 ? edge : Int((points * min(3, max(2, scale))).rounded(.up))
    }

    // MARK: Artwork

    // The artwork numbers its cutouts; the catalog order maps to them.
    private static let kinds = [21, 22, 20, 19, 23, 18, 6, 7, 9, 10, 11, 12, 13, 14, 16, 5, 2, 4]
    private static let orbit = 14
    static let edge = 344
    private static let area = edge * edge

    enum ArtworkError: Error, Equatable { case missing(String), incomplete(String) }

    private let lock = NSLock()
    private var planes: [String: [UInt8]] = [:]
    private var layers: [Int: CGImage] = [:]
    private var layerOrder: [Int] = []
    private var moon: CGImage?
    private var painted: [String: CGImage] = [:]
    private var paintedOrder: [String] = []
    private let bundle: Bundle

    init(bundle: Bundle = .main) { self.bundle = bundle }

    /// One artwork file's four planes, inflated once and kept.
    func artwork(_ name: String) throws -> [UInt8] {
        if let cached = lock.withLock({ planes[name] }) { return cached }
        guard let url = bundle.url(forResource: name, withExtension: "felt", subdirectory: "felt"),
              let packed = try? Data(contentsOf: url), packed.count > 6 else { throw ArtworkError.missing(name) }
        // A zlib stream: a two-byte header, raw deflate, then a four-byte checksum.
        let deflated = packed.subdata(in: 2..<(packed.count - 4)) as NSData
        guard let inflated = try? deflated.decompressed(using: .zlib) as Data, inflated.count == 4 * Self.area else {
            throw ArtworkError.incomplete(name)
        }
        let bytes = [UInt8](inflated)
        lock.withLock { planes[name] = bytes }
        return bytes
    }

    // MARK: Colour

    private static let stepNames = ["deep", "rest", "lit", "fill", "light"]
    // The accent each colour takes, by colour index.
    private static let accents = [13, 13, 5, 1, 2, 13, 2, 5, 13, 5, 1, 3, 7, 1, gold]
    /// Each colour's five steps (deep, rest, lit, fill, light) as sRGB bytes, as the web samples
    /// them from assets/tokens.css through an sRGB canvas: clipped to sRGB, then rounded.
    private static let shades: [[[Double]]] = PanelsTheme.PageKit.avatarColours.map { $0.css.map(sRGBBytes) }
    // --stage-ground, --tone-strong and the cream of the eyes.
    private static let ink = CGColor(srgbRed: 9 / 255, green: 9 / 255, blue: 9 / 255, alpha: 1)
    private static let ivory = CGColor(srgbRed: 236 / 255, green: 236 / 255, blue: 236 / 255, alpha: 1)
    private static let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    private static let cream = CGColor(srgbRed: 0xf4 / 255, green: 0xdd / 255, blue: 0xac / 255, alpha: 1)
    private static func deep(_ colour: Int) -> CGColor {
        let c = shades[colour][0]
        return CGColor(srgbRed: c[0] / 255, green: c[1] / 255, blue: c[2] / 255, alpha: 1)
    }

    /// A CSS colour (`#rrggbb` or `oklch(L C H)`) as sRGB bytes, clipped as a canvas clips it.
    static func sRGBBytes(_ css: String) -> [Double] {
        if css.hasPrefix("#"), let hex = UInt32(css.dropFirst(), radix: 16) {
            return [Double((hex >> 16) & 255), Double((hex >> 8) & 255), Double(hex & 255)]
        }
        let parts = css.dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        let (lightness, chroma, hue) = (parts[0], parts[1], parts[2] * .pi / 180)
        let (a, b) = (chroma * cos(hue), chroma * sin(hue))
        let l = pow(lightness + 0.3963377773761749 * a + 0.2158037573099136 * b, 3)
        let m = pow(lightness - 0.1055613458156586 * a - 0.0638541728258133 * b, 3)
        let s = pow(lightness - 0.0894841775298119 * a - 1.2914855480194092 * b, 3)
        let linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s]
        return linear.map { value in
            let v = min(1, max(0, value))
            return ((v <= 0.0031308 ? 12.92 * v : 1.055 * pow(v, 1 / 2.4) - 0.055) * 255).rounded()
        }
    }

    /// A Uint8ClampedArray store: round half to even, then clamp.
    private static func clamped(_ value: Double) -> UInt8 {
        UInt8(min(255, max(0, value.rounded(.toNearestOrEven))))
    }
    /// The dye table: 256 entries for the green key in the owner's colour, then 256 for the
    /// red key in its accent. A sidebar mark takes its step in the felt shadows, with the same
    /// highlights.
    private static func dye(_ colour: Int, mini: Bool, markStep: MarkStep?) -> [UInt8] {
        let isGold = colour == gold
        let fill = shades[colour][3], light = shades[colour][4]
        let base = (0..<3).map { fill[$0] + (light[$0] - fill[$0]) * (isGold ? 0.40 : 0.12) }
        let shadow = markStep.map { shades[colour][$0.rawValue] }
        let accent = shades[accents[colour]][isGold ? 3 : 4]
        let gain = (mini ? 1.33 : 1.13) * (isGold ? 1.15 : 1)
        var table = [UInt8](repeating: 0, count: 512 * 4)
        for i in 0..<256 {
            let j = i * 4, t = min(1.34, Double(i) * gain / 109), s = Double(max(0, i - 127)) * 0.58
            for c in 0..<3 {
                let felt = shadow.map { $0[c] + (base[c] - $0[c]) * min(1, max(0, t)) } ?? base[c]
                table[j + c] = clamped(felt * t + s)
                table[j + 1024 + c] = clamped(accent[c] * (Double(i) / 179))
            }
        }
        return table
    }

    // MARK: Bitmaps

    private static let space = CGColorSpace(name: CGColorSpace.sRGB)!
    private static func context(_ size: Int) -> CGContext {
        CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    }
    /// Unpremultiplied RGBA bytes as an image, as putImageData stores them.
    private static func image(rgba: [UInt8]) -> CGImage {
        var premultiplied = rgba
        for j in stride(from: 0, to: premultiplied.count, by: 4) {
            let alpha = Int(premultiplied[j + 3])
            if alpha == 255 { continue }
            for c in 0..<3 { premultiplied[j + c] = UInt8((Int(premultiplied[j + c]) * alpha + 127) / 255) }
        }
        let data = CFDataCreate(nil, premultiplied, premultiplied.count)!
        return CGImage(width: edge, height: edge, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: edge * 4, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: CGDataProvider(data: data)!, decode: nil, shouldInterpolate: true, intent: .defaultIntent)!
    }
    private static func scaled(_ image: CGImage, to size: Int) -> CGImage {
        let c = context(size)
        c.interpolationQuality = .high
        c.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
        return c.makeImage()!
    }

    private func moonImage() throws -> CGImage {
        if let moon = lock.withLock({ moon }) { return moon }
        let d = try artwork("moon"), area = Self.area
        var rgba = [UInt8](repeating: 0, count: 4 * area)
        for i in 0..<area { rgba[i * 4] = d[i]; rgba[i * 4 + 1] = d[i + area]; rgba[i * 4 + 2] = d[i + area * 2]; rgba[i * 4 + 3] = d[i + area * 3] }
        let image = Self.image(rgba: rgba)
        lock.withLock { moon = image }
        return image
    }

    /// The dyed cutout of one character in one colour, cached like the web's: the full cutout
    /// above 80 points, else 84 or 144 pixels.
    private func layer(character: Int, colour: Int, markStep: MarkStep?, mini: Bool, full: Bool) throws -> CGImage {
        let kind = Self.kinds[character]
        let key = ((kind * AvatarCatalog.colours.count + colour) * 3 + (markStep?.rawValue ?? 0)) * 4 + (mini ? 1 : 0) + (full ? 2 : 0)
        if let cached = lock.withLock({ layers[key] }) { return cached }
        let raw = try artwork(AvatarCatalog.characters[character]), table = Self.dye(colour, mini: mini, markStep: markStep), area = Self.area
        let threshold: UInt8 = kind == 18 ? 15 : 7
        var d = [UInt8](repeating: 0, count: 4 * area)
        for i in 0..<area {
            let alpha = raw[i + area * 3]
            if alpha == 0 { continue }
            let j = i * 4, r = raw[i], g = raw[area + i], b = raw[area * 2 + i]
            d[j + 3] = alpha
            if b == 0 && ((r == 0 && g > threshold) || (g == 0 && r > 40)) {
                let index = g != 0 ? Int(g) * 4 : 1024 + Int(r) * 4
                d[j] = table[index]; d[j + 1] = table[index + 1]; d[j + 2] = table[index + 2]
            } else { d[j] = r; d[j + 1] = g; d[j + 2] = b }
        }
        let cutout = Self.image(rgba: d)
        let image = full ? cutout : Self.scaled(cutout, to: mini ? 84 : 144)
        lock.withLock {
            layers[key] = image; layerOrder.append(key)
            if layerOrder.count > 43 { layers[layerOrder.removeFirst()] = nil }
        }
        return image
    }

    // MARK: Painting

    /// One look at one displayed size, painted at rest. Painted images are kept, so a screen
    /// that shows it again draws at once.
    func image(_ look: Look, points: CGFloat, scale: CGFloat, role: Role) throws -> CGImage {
        let size = Self.pixels(points, scale: scale)
        let key = "\(look.key).\(size).\(points <= 28).\(points > 80).\(role)"
        if let cached = cachedImage(key) { return cached }
        let image = try paint(look, points: points, size: size, role: role)
        lock.withLock {
            painted[key] = image; paintedOrder.append(key)
            if paintedOrder.count > 400 { painted[paintedOrder.removeFirst()] = nil }
        }
        return image
    }
    /// A painted image already kept, without painting.
    func cached(_ look: Look, points: CGFloat, scale: CGFloat, role: Role) -> CGImage? {
        let size = Self.pixels(points, scale: scale)
        return cachedImage("\(look.key).\(size).\(points <= 28).\(points > 80).\(role)")
    }
    private func cachedImage(_ key: String) -> CGImage? { lock.withLock { painted[key] } }

    private func paint(_ look: Look, points: CGFloat, size: Int, role: Role) throws -> CGImage {
        let tiny = points <= 28
        let kind = Self.kinds[look.character]
        let upper = try layer(character: look.character, colour: look.colour, markStep: look.markStep, mini: tiny, full: points > 80)
        let orbitMoon = kind == Self.orbit ? try moonImage() : nil
        let p = Self.context(size)
        // The canvas's frame: y runs down from the top left.
        p.translateBy(x: 0, y: CGFloat(size)); p.scaleBy(x: 1, y: -1)
        p.interpolationQuality = .high
        p.setLineJoin(.round); p.setLineCap(.round)
        p.translateBy(x: CGFloat(size) / 2, y: CGFloat(size) / 2)
        p.scaleBy(x: CGFloat(size) / 100, y: CGFloat(size) / 100)
        felt(p, role: role, kind: kind, look: look, upper: upper, moon: orbitMoon, tiny: tiny)
        return p.makeImage()!
    }

    private static let sockets: [[Double]] = [
        [64, 225, 258], [64, 245, 256], [59, 258, 256], [72, 191, 257], [61, 220, 256], [66, 215, 256],
        [56, 224, 274], [56, 224, 254], [56, 224, 235], [57, 219, 276], [57, 219, 254], [57, 219, 240],
        [59, 164, 255], [51, 255, 242], [59, 227, 234], [42, 354, 256], [53, 245, 255], [42, 226, 250],
        [56, 235, 236], [40, 230, 257], [66, 254, 256], [55, 260, 264], [53, 362, 255], [67, 236, 257],
    ]

    private func felt(_ p: CGContext, role: Role, kind: Int, look: Look, upper: CGImage, moon: CGImage?, tiny: Bool) {
        let socket = Self.sockets[kind], (space, level, middle) = (socket[0], socket[1], socket[2])
        let object = kind >= 12 && kind != 18 && kind != 21, swatch = role == .eyes
        let cx = (middle / 512 - 0.5) * 100
        let lift: Double = kind >= 9 && kind <= 11 ? 19 : kind == 18 ? 0 : kind >= 15 ? 2 : 0
        let cy = ((level + lift) / (kind == 11 ? 530 : kind >= 6 && kind < 9 ? 493 : 512) - 0.5) * 100
        let studio = kind >= 6 && kind < 12 || kind == 18 || kind == 21
        let base: Double = swatch ? 1 : kind == 23 ? 0.87 : kind == 20 ? 0.972 : kind == 14 ? 0.83 : studio ? 0.902 : tiny ? 0.943 : 0.916
        if swatch {
            p.addPath(Self.roundRect(-45, -31, 90, 62, 11)); p.clip()
            let mag = object ? 1.54 : 1.98
            p.scaleBy(x: mag, y: mag); p.translateBy(x: -cx, y: -cy)
        } else {
            p.translateBy(x: 0, y: studio ? -1.12 : 0)
            p.scaleBy(x: base, y: base)
        }
        Self.draw(p, upper, in: CGRect(x: -50, y: -50, width: 100, height: 100))
        // At rest the moon sits at the front of its orbit.
        if let moon {
            p.saveGState(); p.translateBy(x: 40.5 - 31.3, y: -32 + 32.5)
            Self.draw(p, moon, in: CGRect(x: -50, y: -50, width: 100, height: 100))
            p.restoreGState()
        }
        p.translateBy(x: cx, y: cy)
        if kind == 12 && !tiny && !swatch {
            p.saveGState(); p.translateBy(x: -18, y: 12.4)
            Self.fill(p, Self.roundRect(0, 0, 4.4, 1.15, 0.28), Self.cream)
            p.restoreGState()
        }
        if kind == 16 && !tiny && !swatch {
            p.saveGState(); p.translateBy(x: 21, y: -31)
            Self.fill(p, Self.spark(points: 4, outer: 2, inner: 0.84), Self.ivory)
            p.restoreGState()
        }
        drawEyes(p, role: role, kind: kind, eyes: look.eyes, tiny: tiny, colour: look.colour, spacing: space / 5.12)
    }

    // Half width, half height.
    private static let eyeSizes: [(Double, Double)] = [
        (8.36, 4.05), (6.91, 6.85), (8.95, 5.84), (7.82, 5.4), (3.47, 5.62),
        (7.62, 5.59), (8.57, 5.2), (7.67, 4.41), (6.88, 6.45), (7.24, 7.24), (7.48, 6.51), (7.57, 6.58),
    ]
    // Dark lines on a solid iris, at three details. A wider track reads better small.
    private static func spiralTrack(_ tier: Int) -> CGPath {
        let turns = [1.05, 1.5, 2.28][tier], curve = CGMutablePath()
        for n in 0...96 {
            let k = Double(n) / 96, r = 8.36 * k, t = (k - 1) * turns * 2 * .pi + 0.2
            if n == 0 { curve.move(to: .zero) } else { curve.addLine(to: CGPoint(x: cos(t) * r, y: sin(t) * r)) }
        }
        return curve
    }

    private func drawEyes(_ p: CGContext, role: Role, kind: Int, eyes: Int, tiny: Bool, colour: Int, spacing: Double) {
        let object = kind >= 12 && kind != 18 && kind != 21
        let (w, h) = Self.eyeSizes[eyes]
        var scaleX = 1.0, scaleY = 1.0, gap = spacing, dy = 0.0
        if object {
            let flower = kind == 13, flare = kind == 16, pc = kind == 12
            let boost = kind == 19 ? 1.08 : kind == 20 ? 1.61 : kind == 22 ? 1.29 : kind == 23 ? 1.48 : flower ? 1.25 : flare ? 1.32 : 1.56
            let squareCorner = eyes == 2
            let edge: Double = kind == 19 ? (squareCorner ? 16 : 17.65) : kind == 20 ? 29.7 : kind == 22 ? 21.18
                : kind == 23 ? (squareCorner ? 23.03 : 24.41) : flower ? (squareCorner ? 19.9 : 21.78)
                : flare ? (squareCorner ? 22 : 23.8) : pc ? 24.25 : 31.6
            scaleX = boost; scaleY = boost
            if !pc {
                if eyes == 1 {
                    let round = kind == 19 ? 1.154 : kind == 22 ? 1.39 : flower ? 1.45 : flare ? 1.55 : kind == 23 ? 1.62 : 1.74
                    scaleX = round; scaleY = round
                }
                if eyes == 3 { scaleY *= flower ? 1.14 : 1.065 }
            }
            if [1, 8, 9, 10, 11].contains(eyes) { let fit = min(scaleX, (edge - 1.6) / (w * 2)); scaleX = fit; scaleY = fit }
            if eyes == 4 { scaleX *= 1.11 }
            scaleX = min(scaleX, (edge - 1.1) / (2 * w))
            if tiny { scaleY *= 1.075 }
            let extent = w * scaleX
            gap = min(max(spacing, extent + 1.04), edge - extent)
            if pc { dy = -0.64 }
        } else {
            if kind == 3 { scaleX = 1.09; scaleY = 0.95; gap = 14 }
            else if kind == 5 { scaleX = 1.04; gap = 12.78 }
            else if kind == 4 || kind == 0 { gap = 12.44; scaleX = 1.01 }
            else { gap = kind == 2 ? 11.8 : 11.35 }
            if tiny { scaleY *= 1.145; scaleX *= 1.044 }
            dy = -0.54
        }
        if !object && (eyes == 9 || eyes == 1) { scaleY *= 0.94 }
        if eyes == 9 && tiny { scaleX *= 1.07; scaleY *= 1.06 }
        for s in [-1.0, 1.0] {
            p.saveGState()
            let fringe = kind == 8 && s == 1
            // Each opening widens along its own seam. The hair, centre guard and rolled brim stay in front.
            if !object {
                let outline = kind == 3 ? "M3.3 -6.68L25.26 -6.34V5.52L3.3 7.11Z"
                    : fringe ? "M2.19 -7.52L10.19 -7.51L20.45 -1.11Q17.85 7.42 2.19 7.81Z"
                    : kind == 5 ? "M2.4 -6.8Q12.45 -7.5 23.8 -6.31C23.27 4.12 14.76 7.75 2.4 8.04Z"
                    : kind == 0 || kind == 4 ? "M2.6 -6.79Q13 -8.67 23.09 -6.32C22.19 3.95 14.71 7.74 2.6 8.21Z"
                    : kind == 2 ? "M2.43 -7.32H22.34C21.25 5.05 14.66 8.03 2.43 8.08Z"
                    : "M2.26 -7.58H22.32C20.89 4.83 14.55 7.88 2.26 8.01Z"
                let sy = tiny ? 1.086 : 1
                p.scaleBy(x: s, y: sy)
                let opening = SVGPath.path(outline)
                if !tiny {
                    p.saveGState(); p.setAlpha(0.72); Self.stroke(p, opening, Self.deep(colour), width: 0.84); p.restoreGState()
                }
                Self.fill(p, opening, Self.ink)
                p.addPath(opening); p.clip()
                p.scaleBy(x: s, y: 1 / sy)
            }
            p.translateBy(x: s * (fringe ? 10 : gap), y: dy + (fringe ? 0.43 : 0))
            p.scaleBy(x: scaleX * (fringe ? 0.87 : 1), y: scaleY * (fringe ? 0.93 : 1))
            drawEye(p, role: role, eyes: eyes, side: s, size: (w, h), tiny: tiny)
            p.restoreGState()
        }
    }

    /// One eye at rest, centred on the origin.
    private func drawEye(_ p: CGContext, role: Role, eyes: Int, side s: Double, size: (Double, Double), tiny: Bool) {
        let (w, h) = size, ink = Self.ink, cream = Self.cream
        switch eyes {
        case 0:
            let lid = SVGPath.path("M-8.36 -3.48L8.36 -3.48C7.62 7.16 -7.62 7.16 -8.36 -3.48Z")
            Self.fill(p, lid, cream); p.addPath(lid); p.clip()
            Self.fill(p, Self.ellipse(-3.2, -1.4, 3.14, 3.51), ink)
        case 1:
            // Wide and startled. The whites carry the expression.
            let white = Self.ellipse(0, 0, w, h)
            Self.fill(p, white, cream); p.addPath(white); p.clip()
            let r = tiny ? 2.79 : 2.28
            Self.fill(p, Self.ellipse(0, -0.33, r, r), ink)
        case 3:
            // Raised inner corners with a drooping outer edge.
            p.scaleBy(x: s, y: 1)
            let lid = SVGPath.path("M-7.03 -5.27Q-.56 -1.68 7.79 -.69C7.19 6.97 -7.87 8.32 -7.03 -5.27Z")
            Self.fill(p, lid, cream); p.addPath(lid); p.clip()
            Self.fill(p, Self.ellipse(-1.7, 0.59, 2.88, 3.04), ink)
        case 2:
            p.scaleBy(x: -s, y: tiny ? 1.22 : 1)
            let lid = SVGPath.path("M-8.95 -4.68L8.95 1.36Q-1.58 8.77 -8.95 -4.68Z")
            Self.fill(p, lid, cream); p.addPath(lid); p.clip()
            let tx = -0.48
            Self.fill(p, Self.ellipse(tx, -1.47 + 0.31 * tx, 2.77, 2.93), ink)
        case 4:
            Self.fill(p, Self.roundRect(-w, -h, w * 2, h * 2, w), cream)
        case 5:
            // Skeptic. One raised lid and a low, level second eye.
            if s < 0 {
                p.translateBy(x: 0, y: -0.8)
                let white = Self.ellipse(0, 0, 5.59, 5.59)
                Self.fill(p, white, cream); p.addPath(white); p.clip()
                Self.fill(p, Self.ellipse(1, 0.85, 2.52, 2.9), ink)
            } else {
                p.rotate(by: 0.125)
                let lid = SVGPath.path("M-7.5 -.33H7.62C6.33 6.36 -6.02 6.81 -7.5 -.33Z")
                Self.fill(p, lid, cream); p.addPath(lid); p.clip()
                Self.fill(p, Self.ellipse(-0.7, 0.45, 2.81, 2.86), ink)
            }
        case 6:
            p.scaleBy(x: s, y: 1)
            let lid = SVGPath.path("M-8.57 .8Q-4.39 -6.73 8.57 -4.46C6.16 5.75 -1.23 7.1 -8.57 .8Z")
            Self.fill(p, lid, cream); p.addPath(lid); p.clip()
            p.translateBy(x: -0.31, y: 0.28)
            p.scaleBy(x: tiny ? 1.26 : 1, y: 1)
            Self.fill(p, SVGPath.path("M0 -7.2C-2.63 -2.95 -2.4 2.92 0 6.35C2.4 2.92 2.63 -2.95 0 -7.2Z"), ink)
        case 7:
            p.rotate(by: -s * 0.12)
            Self.fill(p, SVGPath.path("M-7.67 3.54C-6.41 -6.17 4.06 -8.93 7.67 3.54Q7.74 5.1 6.18 4.19Q.02 -2.52 -6.38 4.26Q-7.88 5.22 -7.67 3.54Z"), cream)
        case 8:
            Self.fill(p, SVGPath.path("M0 -6.45Q1.44 -1.3 6.88 0Q1.46 1.46 0 6.45Q-1.6 1.44 -6.88 0Q-1.46 -1.66 0 -6.45Z"), cream)
        case 9:
            let iris = Self.ellipse(0, 0, w, h)
            Self.fill(p, iris, cream); p.addPath(iris); p.clip()
            let tier = tiny ? 0 : role == .choice || role == .head ? 1 : 2
            let pen = [3.04, 2.31, 1.67][tier]
            Self.fill(p, Self.ellipse(0, 0, pen * 0.82, pen * 0.82), ink)
            Self.stroke(p, Self.spiralTrack(tier), ink, width: pen)
        case 10:
            // Crosses keep their own stroke.
            p.rotate(by: s * 0.095)
            p.rotate(by: -s * 0.12)
            p.setLineCap(.butt)
            Self.stroke(p, SVGPath.path("M-3.72 -3.64L3.72 3.64M3.72 -3.64L-3.72 3.64"), Self.white, width: tiny ? 3.22 : 2.56)
        default:
            p.translateBy(x: 0, y: 0.14)
            p.rotate(by: 0.12 * s)
            // The heart keeps its notch on small stamps.
            let size = tiny ? 0.9 : 0.85
            p.scaleBy(x: size, y: size)
            Self.fill(p, SVGPath.path("M0 -3.15C2.63 -7.88 8.44 -5.95 7.24 -1.32C6.45 1.65 2.45 4.65 0 6.37C-2.45 4.65 -6.45 1.65 -7.24 -1.32C-8.44 -5.95 -2.63 -7.88 0 -3.15Z"), cream)
        }
    }

    // MARK: Pen

    /// Draws an image the right way up in the canvas frame.
    private static func draw(_ p: CGContext, _ image: CGImage, in rect: CGRect) {
        p.saveGState()
        p.translateBy(x: rect.minX, y: rect.maxY); p.scaleBy(x: 1, y: -1)
        p.draw(image, in: CGRect(origin: .zero, size: rect.size))
        p.restoreGState()
    }
    private static func fill(_ p: CGContext, _ path: CGPath, _ colour: CGColor) {
        p.addPath(path); p.setFillColor(colour); p.fillPath()
    }
    private static func stroke(_ p: CGContext, _ path: CGPath, _ colour: CGColor, width: Double) {
        p.addPath(path); p.setStrokeColor(colour); p.setLineWidth(width); p.strokePath()
    }
    private static func ellipse(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> CGPath {
        CGPath(ellipseIn: CGRect(x: x - w, y: y - h, width: 2 * w, height: 2 * h), transform: nil)
    }
    private static func roundRect(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double) -> CGPath {
        let radius = min(r, w / 2, h / 2) * 0.99999
        return CGPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerWidth: radius, cornerHeight: radius, transform: nil)
    }
    private static func spark(points n: Int, outer r: Double, inner b: Double) -> CGPath {
        let path = CGMutablePath()
        for i in 0..<(2 * n) {
            let t = Double.pi * Double(i) / Double(n), m = i % 2 == 1 ? b : r
            let point = CGPoint(x: m * cos(t), y: m * sin(t))
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }
}
