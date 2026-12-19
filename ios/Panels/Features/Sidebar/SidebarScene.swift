import SwiftUI

/// The Richer print stays behind the entire card, independent of press and selection.
struct SidebarScene: View {
    let owner: AvatarOwner
    let colours: ColourSteps

    // Same UTF-8 fold as sidebarScene.ts. Zero reserves the castle for Chief.
    private var scene: Int {
        switch owner {
        case .chief: 0
        case .manager(let id): 1 + id.utf8.reduce(0) { ($0 * 31 + Int($1)) % 7 }
        }
    }

    var body: some View {
        Canvas { context, size in
            draw(&context, size: size)
        }
        .opacity(0.9)
        .background(colours.lit.opacity(0.64))
        .background(PanelsTheme.Web.rail)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func draw(_ canvas: inout GraphicsContext, size: CGSize) {
        let index = scene
        let w = size.width, h = size.height
        let narrow = w < 240
        let shore = narrow ? 79 : h - 3
        let deep = colours.deep.mix(with: PanelsTheme.Web.recessed, by: 0.36)
        let bright = colours.light.mix(with: PanelsTheme.Web.secondary, by: 0.24)
        let ink = colours.fill.mix(with: PanelsTheme.Web.faint, by: 0.35)
        let paper = PanelsTheme.Web.text.mix(with: colours.light, by: 0.3)
        let shadow = PanelsTheme.Web.recessed
        var seed = UInt32(index * 633 + 183)
        func random() -> CGFloat {
            seed = seed &* 1664525 &+ 1013904223
            return CGFloat(seed) / 4294967296
        }
        func dot(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat, _ color: Color) {
            let box = CGRect(x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius)
            canvas.fill(Path(ellipseIn: box), with: .color(color))
        }
        func printShape(_ d: String, _ x: CGFloat, _ y: CGFloat, _ scale: CGFloat, _ color: Color) {
            var layer = canvas
            layer.translateBy(x: x, y: y)
            layer.scaleBy(x: scale, y: scale)
            layer.fill(Path(SVGPath.path(d)), with: .color(color))
        }
        func hill(_ y: CGFloat, _ amplitude: CGFloat, _ color: Color) {
            let phase = random() * 7
            var path = Path()
            path.move(to: CGPoint(x: 0, y: h))
            for x in stride(from: CGFloat.zero, through: w + 2, by: 2) {
                let top = y + cos(x / 29 + phase) * amplitude + random() * 1.3
                path.addLine(to: CGPoint(x: x, y: top))
            }
            path.addLine(to: CGPoint(x: w, y: h))
            canvas.fill(path, with: .color(color))
        }

        for _ in 0..<Int(w / 10) {
            dot(random() * w, random() * (narrow ? 60 : 22), random() + 0.2, paper.opacity(0.5))
        }
        if index != 4 {
            let x: CGFloat = narrow ? w - 98 : w > 290 ? 95 : 78
            if index == 1 || index == 7 {
                printShape("M5 -12A12 12 0 1 0 12 6A12 12 0 0 1 5 -12", x, 19, 0.9, paper)
            } else {
                dot(x, 20, 16, bright.opacity(0.24))
                dot(x, 20, 11.5, paper.mix(with: bright, by: 0.42))
            }
            for i in 0..<3 {
                printShape("M-6 -2Q-1 -2 0 0Q3 -3 7 -2Q3 -1 0 2Q-1 0 -6 -2", (narrow ? w - 47 : 145) + CGFloat(i * 11), CGFloat(17 - i * 5), i == 1 ? 0.74 : 0.45, paper.opacity(0.82))
            }
            hill(shore - 15, 6, bright.opacity(0.31))
            hill(shore - 6, 4, ink.opacity(0.88))
            hill(shore - 1, 5, deep)
        }

        let tree = "M0 -42L5 -25H3L8 -12H5L10 0H-10L-5 -12H-8L-3 -25H-5Z"
        let x = w - (narrow ? 42 : 24)
        switch index {
        case 0:
            printShape("M-26 0V-13H10V0Z", x, shore, 1, deep)
            for (offset, scale) in [(-27, 0.54), (-13, 0.75), (2, 0.51)] {
                let tower = x + CGFloat(offset)
                printShape("M-5 0V-28H5V0Z", tower, shore, scale, colours.deep)
                printShape("M-7 -26L0 -47L7 -26ZM0 -54L11 -51L0 -49Z", tower, shore, scale, bright)
                printShape("M-1 -23H1V-16H-1Z", tower, shore, scale, paper)
            }
            for _ in 0..<8 { printShape(tree, w - random() * 75, shore + 5, random() * 0.27 + 0.17, shadow) }
        case 1, 7:
            for _ in 0..<30 {
                let left = random() * w, height = random() * 26 + 5
                if left > 110 && left < w - 65 && height > 15 { continue }
                canvas.fill(Path(CGRect(x: left, y: shore - height, width: 12, height: height + 18)), with: .color(deep))
                for i in 0..<4 { dot(left + CGFloat(3 + i % 2 * 4), shore - height + CGFloat(4 + i / 2 * 5), 1, bright.opacity(random())) }
            }
            if index == 1 {
                let mast = Path(SVGPath.path("M-10 0L0 -56L10 0M-6 -17L4 -28H-4L6 -17H-6M-3 -36H3M0 -56V-63"))
                canvas.stroke(mast.offsetBy(dx: w - 39, dy: shore), with: .color(shadow), lineWidth: 2)
                dot(w - 39, shore - 64, 2, bright)
            } else {
                printShape("M-18 0L-13 -21V-32H12V-21L18 0ZM-17 -33L0 -46L17 -33Z", x, shore, 0.78, deep)
                printShape("M-9 -30H9V-24H-9Z", x, shore, 0.78, bright)
            }
        case 2:
            for _ in 0..<57 {
                let left = random() * w
                let edge = max(0, (left - w + 60) / 60, 1 - left / 116)
                printShape(tree, left, shore, 0.09 + random() * 0.31 + edge * 0.68, colours.deep.opacity(0.55))
            }
            printShape("M-10 0V-10L-3 -17H8L15 -10V0Z", w - 54, shore - 5, 0.84, deep)
            printShape("M-12 -9L-4 -18H9L16 -9H3L-4 -15ZM-7 -8H-4V-4H-7Z", w - 54, shore - 5, 0.84, paper)
            for i in 0..<3 { printShape(tree, w - 9 - CGFloat(i * 11), shore + 4, 1.58 - CGFloat(i) * 0.37, deep) }
        case 3:
            let scale: CGFloat = narrow ? 0.94 : w <= 290 ? 0.4 : 0.58
            printShape("M-24 0V-20H24V0ZM-28 -21L0 -33L28 -21ZM-15 -28A15 15 0 0 1 15 -28Z", x, shore, scale, deep)
            for i in 0..<6 { printShape("M0 -17H3.8V-3H0Z", x + (CGFloat(i) * 7.5 - 20) * scale, shore, scale, bright) }
        case 4:
            for _ in 0..<18 { printShape("M0 0H12L-42 70Z", random() * w, 0, 1, bright.opacity(0.055)) }
            for i in 0..<6 { printShape("M-7 0Q-3 -6 5 0L10 -3V3L5 0Q-3 6 -7 0", w - CGFloat(39 + i * 14), 12 + sin(CGFloat(i)) * 6, random() * 0.45 + 0.45, paper) }
            for _ in 0..<17 { printShape("M0 10Q-9 -6 -6 -21Q-3 -36 -10 -52Q2 -44 0 -32Q-2 -20 4 10", w - random() * 55, shore, random() + 0.3, ink) }
        case 5:
            for i in 0..<3 {
                let left = x - 36 + CGFloat(i * 20), scale = 0.6 + random() * 0.43
                printShape("M-12 0V-22L0 -37L12 -22V0Z", left, shore, scale, deep)
                printShape("M-8 -12H-2V-3H-8ZM2 -12H8V-3H2Z", left, shore, scale, bright)
            }
        default:
            for _ in 0..<18 {
                let left = random() * w, scale = random() * 0.57 + 0.28
                if left > 98 && left < w - 67 && scale > 0.58 { continue }
                let top = shore + 8 - 36 * scale
                printShape("M0 0Q-10 -15 0 -36Q-8 -15 2 0Z", left, shore + 8, scale, ink)
                for i in 0..<6 {
                    let angle = CGFloat(i) * .pi / 3
                    dot(left + 6 * scale * cos(angle), top + 6 * scale * sin(angle), 4 * scale, paper)
                }
                dot(left, top, 4 * scale, bright)
            }
        }
        hill(shore, 3, shadow.opacity(0.61))
        for _ in 0..<120 { dot(random() * w, shore + random() * 13, 0.45, paper.opacity(0.49)) }
    }
}
