import SwiftUI

struct ConversationItemIcon: View {
    let mark: ConversationItemMark
    var size: CGFloat = PanelsTheme.Item.slot

    var body: some View {
        Canvas { context, canvas in
            let parts: [ConversationIconPart]
            let grid: CGFloat
            switch mark {
            case .icon(let name): parts = name.parts; grid = 16
            case .glyph(let kind): parts = kind.glyphPaths.map { .stroke($0, width: 2) }; grid = 24
            }
            let scale = canvas.width / grid
            let transform = CGAffineTransform(scaleX: scale, y: scale)
            for part in parts {
                switch part {
                case .stroke(let data, let width):
                    let path = Path(SVGPath.path(data)).applying(transform)
                    context.stroke(path, with: .foreground,
                                   style: StrokeStyle(lineWidth: width * scale, lineCap: .round, lineJoin: .round))
                case .fill(let data):
                    context.fill(Path(SVGPath.path(data)).applying(transform), with: .foreground)
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

enum ConversationIconPart: Sendable {
    /// A stroked path, its width on the icon's own grid.
    case stroke(String, width: CGFloat)
    case fill(String)
}

private func circle(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) -> String {
    "M\(cx - r) \(cy)a\(r) \(r) 0 1 0 \(2 * r) 0a\(r) \(r) 0 1 0 \(-2 * r) 0z"
}
private func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> String {
    "M\(x + r) \(y)h\(w - 2 * r)a\(r) \(r) 0 0 1 \(r) \(r)v\(h - 2 * r)a\(r) \(r) 0 0 1 \(-r) \(r)h\(-(w - 2 * r))a\(r) \(r) 0 0 1 \(-r) \(-r)v\(-(h - 2 * r))a\(r) \(r) 0 0 1 \(r) \(-r)z"
}

extension ConversationItemIconName {
    var parts: [ConversationIconPart] {
        switch self {
        case .read: [.stroke("M4 2.5h5l3 3v8H4z M9 2.5v3h3", width: 1.5)]
        case .search: [.stroke(circle(7, 7, 4), width: 1.5), .stroke("m10 10 3 3", width: 1.5)]
        case .exec: [.stroke("m3 4.5 3.5 3.5L3 11.5M8 12h5", width: 1.5)]
        case .edit: [.stroke("M3 13l.6-2.6L10.5 3.5l2 2-6.9 6.9z", width: 1.5)]
        case .agent: [.stroke(circle(8, 6, 2.5), width: 1.5), .stroke("M3.5 13.5c.8-2.2 2.5-3.3 4.5-3.3s3.7 1.1 4.5 3.3", width: 1.5)]
        case .ticket: [.stroke(rect(2.5, 3.5, 11, 9, 2), width: 1.5), .stroke("M5.5 7h5M5.5 9.5h3", width: 1.5)]
        case .background: [.stroke("M8 2.5 13.5 5.5 8 8.5 2.5 5.5z", width: 1.4), .stroke("m2.5 8.3 5.5 3 5.5-3M2.5 11 8 14l5.5-3", width: 1.4)]
        case .shield: [.stroke("M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z", width: 1.5), .stroke("m5.8 8 1.6 1.6L10.4 6.6", width: 1.5)]
        case .shieldX: [.stroke("M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z", width: 1.5), .stroke("m6.3 6.3 3.4 3.4m0-3.4-3.4 3.4", width: 1.5)]
        case .question: [.stroke(circle(8, 8, 5.5), width: 1.5), .stroke("M6.4 6.4a1.7 1.7 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2", width: 1.4), .fill(circle(8, 11, 0.8))]
        case .key: [.stroke(circle(5.5, 10.5, 2.8), width: 1.5), .stroke("m7.5 8.5 5-5M11 5l1.5 1.5", width: 1.5)]
        case .command: [.stroke(rect(2.5, 2.5, 11, 11, 2.5), width: 1.5), .stroke("M9.5 5 6.5 11", width: 1.5)]
        case .info: [.stroke(circle(8, 8, 5.5), width: 1.5), .stroke("M8 7.3v3.4", width: 1.5), .fill(circle(8, 5.2, 0.85))]
        case .panels: [.stroke(rect(2.5, 3, 4.5, 10, 1.5), width: 1.5), .stroke(rect(9, 3, 4.5, 10, 1.5), width: 1.5)]
        case .message: [.stroke("M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h.5", width: 1.5), .stroke("M3 4.5V11", width: 1.5)]
        case .model: [.stroke(rect(4, 4, 8, 8, 2), width: 1.5), .stroke("M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2", width: 1.3)]
        case .compact: [.stroke("M8 2v4M6 4.5 8 6.5l2-2M8 14v-4M6 11.5 8 9.5l2 2M3 8h10", width: 1.5)]
        case .check: [.stroke("m3.5 8.5 3 3 6-7", width: 1.6)]
        case .clock: [.stroke(circle(8, 8, 5.5), width: 1.5), .stroke("M8 5v3.2l2 1.3", width: 1.5)]
        case .stop: [.stroke(circle(8, 8, 5.5), width: 1.5), .fill(rect(6, 6, 4, 4, 0.8))]
        case .copy: [.stroke(rect(5.5, 5.5, 8, 8, 1.5), width: 1.4), .stroke("M10.5 3.5v-.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5", width: 1.4)]
        case .dots: [.fill(circle(3.5, 8, 1.2)), .fill(circle(8, 8, 1.2)), .fill(circle(12.5, 8, 1.2))]
        case .chevron: [.stroke("M6.5 4.5 10 8l-3.5 3.5", width: 1.5)]
        case .eye: [.stroke("M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8Z", width: 1.4), .stroke(circle(8, 8, 2), width: 1.4)]
        }
    }
}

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

/// The ring that stands in an item's icon slot while the thing runs or waits: 12 points,
/// centred in the 16-point slot, a faint track and one turning quarter. A machine whose
/// activity is unknown shows it still, and so does Reduce Motion.
struct ConversationItemRing: View {
    var turning = true
    var color: Color = PanelsTheme.Item.ringHead
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let still = !turning || reduceMotion
        TimelineView(.animation(paused: still)) { timeline in
            let angle = still ? 0 : timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1) * 360
            ZStack {
                Circle().stroke(PanelsTheme.Item.ringTrack, lineWidth: 2)
                Circle().trim(from: 0, to: 0.25).stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .butt))
                    .rotationEffect(.degrees(angle - 90))
            }
            .padding(1)
            .frame(width: PanelsTheme.Item.ring, height: PanelsTheme.Item.ring)
        }
        .frame(width: PanelsTheme.Item.slot, height: PanelsTheme.Item.slot)
        .accessibilityHidden(true)
    }
}
