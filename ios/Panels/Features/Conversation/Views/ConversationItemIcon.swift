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
        case .sendBack: [.stroke("M6 4 3 7l3 3", width: 1.5), .stroke("M3.5 7H10a3 3 0 0 1 0 6H8", width: 1.5)]
        case .clock: [.stroke(circle(8, 8, 5.5), width: 1.5), .stroke("M8 5v3.2l2 1.3", width: 1.5)]
        case .stop: [.stroke(circle(8, 8, 5.5), width: 1.5), .fill(rect(6, 6, 4, 4, 0.8))]
        case .copy: [.stroke(rect(5.5, 5.5, 8, 8, 1.5), width: 1.4), .stroke("M10.5 3.5v-.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5", width: 1.4)]
        case .dots: [.fill(circle(3.5, 8, 1.2)), .fill(circle(8, 8, 1.2)), .fill(circle(12.5, 8, 1.2))]
        case .chevron: [.stroke("M6.5 4.5 10 8l-3.5 3.5", width: 1.5)]
        case .eye: [.stroke("M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8Z", width: 1.4), .stroke(circle(8, 8, 2), width: 1.4)]
        }
    }
}

/// The ring that stands in an item's icon slot while the thing runs or waits: 12 points,
/// centred in the 16-point slot, a faint track and one turning quarter. A machine whose
/// activity is unknown shows it still, and so does Reduce Motion.
struct ConversationItemRing: View {
    var turning = true
    var color: Color = PanelsTheme.Item.ringHead

    /// The app's one ring, turned by Core Animation, so a running item costs no frame work.
    var body: some View {
        RingSpinner(size: .item, color: color, still: !turning)
            .frame(width: PanelsTheme.Item.slot, height: PanelsTheme.Item.slot)
            .accessibilityHidden(true)
    }
}
