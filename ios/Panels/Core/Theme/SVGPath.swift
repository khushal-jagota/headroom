import CoreGraphics
import Foundation

/// A small reader for SVG path data: the commands the icon set uses (M L H V C S Q A Z,
/// absolute and relative). Arcs become cubic curves.
enum SVGPath {
    static func path(_ data: String) -> CGPath {
        let path = CGMutablePath()
        var tokens = Tokens(data)
        var current = CGPoint.zero, start = CGPoint.zero, lastControl: CGPoint? = nil
        var command: Character = "M"
        while let next = tokens.peekCommand() ?? (tokens.hasNumber ? command : nil) {
            if tokens.peekCommand() != nil { tokens.skipCommand() }
            command = next
            let relative = command.isLowercase
            let origin = relative ? current : .zero
            func point() -> CGPoint { let x = tokens.number(), y = tokens.number(); return CGPoint(x: origin.x + x, y: origin.y + y) }
            switch command.uppercased().first! {
            case "M":
                current = point(); start = current; path.move(to: current); lastControl = nil
                // Coordinates after a move continue as lines.
                command = relative ? "l" : "L"
            case "L": current = point(); path.addLine(to: current); lastControl = nil
            case "H": current.x = (relative ? current.x : 0) + tokens.number(); path.addLine(to: current); lastControl = nil
            case "V": current.y = (relative ? current.y : 0) + tokens.number(); path.addLine(to: current); lastControl = nil
            case "C":
                let c1 = point(), c2 = point(), end = point()
                path.addCurve(to: end, control1: c1, control2: c2); lastControl = c2; current = end
            case "S":
                let c1 = lastControl.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                let c2 = point(), end = point()
                path.addCurve(to: end, control1: c1, control2: c2); lastControl = c2; current = end
            case "Q":
                let c = point(), end = point()
                path.addQuadCurve(to: end, control: c); lastControl = nil; current = end
            case "A":
                let rx = tokens.number(), ry = tokens.number(), rotation = tokens.number()
                let large = tokens.flag(), sweep = tokens.flag()
                let end = point()
                arc(path, from: current, to: end, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep)
                current = end; lastControl = nil
            case "Z":
                path.closeSubpath(); current = start; lastControl = nil
            default:
                return path
            }
        }
        return path
    }

    /// An SVG arc as cubic curves (the endpoint-to-centre conversion of the SVG spec).
    private static func arc(_ path: CGMutablePath, from p0: CGPoint, to p1: CGPoint, rx rxIn: CGFloat, ry ryIn: CGFloat,
                            rotation: CGFloat, large: Bool, sweep: Bool) {
        var rx = abs(rxIn), ry = abs(ryIn)
        guard rx > 0, ry > 0, p0 != p1 else { path.addLine(to: p1); return }
        let phi = rotation * .pi / 180, cosPhi = cos(phi), sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var factor = sqrt(max(0, numerator / denominator))
        if large == sweep { factor = -factor }
        let cxp = factor * rx * y1 / ry, cyp = -factor * ry * x1 / rx
        let cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2
        let cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let sign: CGFloat = ux * vy - uy * vx < 0 ? -1 : 1
            let dot = (ux * vx + uy * vy) / (sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy))
            return sign * acos(min(1, max(-1, dot)))
        }
        let theta1 = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
        var delta = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
        if !sweep && delta > 0 { delta -= 2 * .pi } else if sweep && delta < 0 { delta += 2 * .pi }
        let segments = max(1, Int(ceil(abs(delta) / (.pi / 2))))
        let step = delta / CGFloat(segments)
        let k = 4 / 3 * tan(step / 4)
        var theta = theta1
        func onEllipse(_ t: CGFloat) -> CGPoint {
            CGPoint(x: cx + rx * cos(t) * cosPhi - ry * sin(t) * sinPhi, y: cy + rx * cos(t) * sinPhi + ry * sin(t) * cosPhi)
        }
        func derivative(_ t: CGFloat) -> CGPoint {
            CGPoint(x: -rx * sin(t) * cosPhi - ry * cos(t) * sinPhi, y: -rx * sin(t) * sinPhi + ry * cos(t) * cosPhi)
        }
        for _ in 0..<segments {
            let next = theta + step
            let a = onEllipse(theta), b = onEllipse(next), da = derivative(theta), db = derivative(next)
            path.addCurve(to: b, control1: CGPoint(x: a.x + k * da.x, y: a.y + k * da.y),
                          control2: CGPoint(x: b.x - k * db.x, y: b.y - k * db.y))
            theta = next
        }
    }

    private struct Tokens {
        let characters: [Character]
        var at = 0
        init(_ text: String) { characters = Array(text) }
        mutating func skipSeparators() { while at < characters.count, characters[at] == " " || characters[at] == "," || characters[at] == "\n" { at += 1 } }
        mutating func peekCommand() -> Character? {
            skipSeparators()
            guard at < characters.count, characters[at].isLetter else { return nil }
            return characters[at]
        }
        mutating func skipCommand() { at += 1 }
        var hasNumber: Bool {
            mutating get {
                skipSeparators()
                guard at < characters.count else { return false }
                let c = characters[at]
                return c.isNumber || c == "-" || c == "." || c == "+"
            }
        }
        /// A flag of an arc: one digit, which may run straight into the next number.
        mutating func flag() -> Bool {
            skipSeparators()
            guard at < characters.count else { return false }
            defer { at += 1 }
            return characters[at] == "1"
        }
        mutating func number() -> CGFloat {
            skipSeparators()
            var text = ""
            var seenDot = false, seenExponent = false
            while at < characters.count {
                let c = characters[at]
                if c.isNumber { text.append(c) }
                else if (c == "-" || c == "+") && (text.isEmpty || text.last == "e") { text.append(c) }
                else if c == "." && !seenDot && !seenExponent { seenDot = true; text.append(c) }
                else if c == "e" && !seenExponent && !text.isEmpty { seenExponent = true; text.append(c) }
                else { break }
                at += 1
            }
            return CGFloat(Double(text) ?? 0)
        }
    }
}
