import JavaScriptCore
import SwiftUI

struct SidebarScene: View {
    let character: String
    let colours: ColourSteps
    let light: Bool
    let title: CGRect?
    let stacked: Bool
    let size: CGSize
    @Environment(\.displayScale) private var scale
    @State private var rendered: (print: StoryPrint, image: CGImage)?

    var body: some View {
        let print = StoryPrint(character: character, title: title, stacked: stacked,
                               width: Int(size.width.rounded()),
                               height: Int(size.height.rounded()), scale: scale, colours: colours.css, light: light)
        ZStack {
            PanelsTheme.Web.rail
            if let rendered, rendered.print == print {
                Image(decorative: rendered.image, scale: scale).resizable()
            }
        }
        .task(id: print) {
            guard print.width > 0, print.height > 0 else { return }
            if let image = await StoryPainter.shared.image(print), !Task.isCancelled {
                rendered = (print, image)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct StoryPrint: Equatable, Sendable {
    let character: String
    let title: CGRect?
    let stacked: Bool
    let width, height: Int
    let scale: CGFloat
    let colours: [String]
    let light: Bool
}

/// Run only the bundled, DOM-free generator. Reuse one context off the main thread.
private actor StoryPainter {
    static let shared = StoryPainter()
    private let images = NSCache<NSString, CGImage>()
    private let generate: JSValue
    private let grain: CGImage

    init() {
        let folder = Bundle.main.resourceURL!.appendingPathComponent("storybook")
        let source = try! String(contentsOf: folder.appendingPathComponent("scene.js"), encoding: .utf8)
        // JavaScriptCore evaluates a script, not an ES module.
        let function = source.replacingOccurrences(of: "export default function scene", with: "function scene")
        generate = JSContext()!.evaluateScript(function + "\nscene")!
        grain = UIImage(contentsOfFile: folder.appendingPathComponent("grain.png").path)!.cgImage!
        images.totalCostLimit = 24 * 1024 * 1024
    }

    // The horizontal and vertical gradients match the SVG mask. Cut their intersection
    // out of the illustration layer before it meets the background and grain.
    private func fadeIllustration(_ context: CGContext, behind title: CGRect) {
        func fade(from start: CGPoint, to end: CGPoint, edge: CGFloat) {
            let stops: [CGFloat] = [0, edge, 1 - edge, 1]
            let gradient = CGGradient(colorSpace: CGColorSpaceCreateDeviceGray(),
                                      colorComponents: [0, 0, 0, 1, 0, 1, 0, 0], locations: stops, count: 4)!
            context.drawLinearGradient(gradient, start: start, end: end,
                                       options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
        context.saveGState()
        context.setBlendMode(.destinationOut)
        context.setAlpha(0.76)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        fade(from: CGPoint(x: title.minX - 16, y: 0), to: CGPoint(x: title.maxX + 17, y: 0),
             edge: 15 / (title.width + 33))
        context.setBlendMode(.destinationIn)
        fade(from: CGPoint(x: 0, y: title.minY - 9), to: CGPoint(x: 0, y: title.maxY + 9),
             edge: 10 / (title.height + 18))
        context.endTransparencyLayer()
        context.restoreGState()
    }

    func image(_ print: StoryPrint) -> CGImage? {
        let key = "\(print.light):\(print.character):\(print.stacked):\(String(describing: print.title)):\(print.width)x\(print.height)@\(print.scale):\(print.colours)" as NSString
        if let image = images.object(forKey: key) { return image }
        let scale = print.scale
        let size = CGSize(width: print.width, height: print.height)
        guard let svg = generate.call(withArguments: [print.width, print.height, print.character, print.stacked])?.toString(),
              let context = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale),
                                      bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.translateBy(x: 0, y: size.height * scale)
        context.scaleBy(x: scale, y: -scale)
        let reader = StorySVG(context: context, colours: print.colours, light: print.light)
        context.setFillColor(reader.paint)
        context.fill(CGRect(origin: .zero, size: size))
        context.setAlpha(0.9)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        let parser = XMLParser(data: Data(svg.utf8))
        parser.delegate = reader
        guard parser.parse() else { return nil }
        if let title = print.title { fadeIllustration(context, behind: title) }
        context.endTransparencyLayer()

        // The same 240-pixel tile covers 120 points, at the Richer opacity.
        context.setBlendMode(.softLight)
        context.setAlpha(0.20)
        context.scaleBy(x: 1, y: -1)
        context.draw(grain, in: CGRect(x: 0, y: -120, width: 120, height: 120), byTiling: true)
        guard let image = context.makeImage() else { return nil }
        images.setObject(image, forKey: key, cost: image.bytesPerRow * image.height)
        return image
    }
}

/// Only the elements emitted by scene.js. The Richer palette follows WorkspaceRailCard.
private final class StorySVG: NSObject, XMLParserDelegate {
    let context: CGContext
    let paint: CGColor
    let palette: [String: CGColor]

    init(context: CGContext, colours: [String], light: Bool) {
        self.context = context
        let steps = colours.map(FeltPainter.sRGBBytes)
        func mix(_ step: Int, _ weight: Double, _ base: String) -> CGColor {
            let c = zip(steps[step], FeltPainter.sRGBBytes(base)).map { ($0 * weight + $1 * (1 - weight)) / 255 }
            return CGColor(red: c[0], green: c[1], blue: c[2], alpha: 1)
        }
        let mist = mix(4, 0.76, light ? "#625e57" : "#a7a7a7")
        let ink = mix(3, 0.65, light ? "#a29d93" : "#626262")
        paint = mix(2, 1, "#000000").copy(alpha: 0.64)!
        palette = [
            "var(--depth)": mix(0, 0.64, light ? "#f0eee7" : "#0e0e0e"),
            "var(--dusk)": mix(0, 1, "#000000"),
            "var(--cream)": mix(4, 0.3, light ? "#34322e" : "#dadada"),
            "var(--shadow)": mix(0, 0, light ? "#e9e6dd" : "#090909"),
            "var(--ink)": ink, "var(--aqua)": ink,
            "var(--gleam)": mist, "var(--honey)": mist, "var(--coral)": mist,
        ]
        super.init()
        context.setLineCap(.round)
        context.setLineJoin(.round)
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?,
                qualifiedName: String?, attributes a: [String: String]) {
        guard name != "svg" else { return }
        func number(_ key: String) -> CGFloat { CGFloat(Double(a[key]!)!) }
        context.saveGState()
        context.setAlpha(number("opacity"))
        if name == "g" {
            // The selected print holds the web animation at its endpoint.
            if a["class"] == "drift" { context.translateBy(x: -9, y: 2) }
            if let transform = a["transform"], !transform.isEmpty {
                let v = transform.split(whereSeparator: { "() ".contains($0) }).compactMap { Double($0) }
                context.translateBy(x: v[0], y: v[1])
                context.rotate(by: v[2] * .pi / 180)
                context.scaleBy(x: v[3], y: v[3])
            }
            context.beginTransparencyLayer(auxiliaryInfo: nil)
            return
        }
        if name == "path" {
            context.addPath(SVGPath.path(a["d"]!))
        } else {
            context.translateBy(x: number("cx"), y: number("cy"))
            if let transform = a["transform"] {
                let angle = transform.dropFirst("rotate(".count).prefix { $0 != " " }
                context.rotate(by: Double(angle)! * .pi / 180)
            }
            let rx = number(name == "circle" ? "r" : "rx"), ry = name == "circle" ? rx : number("ry")
            context.addEllipse(in: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2))
        }
        if let stroke = a["stroke"] {
            context.setLineWidth(number("stroke-width"))
            context.setStrokeColor(palette[stroke]!)
            context.strokePath()
        } else {
            context.setFillColor(palette[a["fill"]!]!)
            context.fillPath()
        }
        context.restoreGState()
    }

    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        if name == "g" {
            context.endTransparencyLayer()
            context.restoreGState()
        }
    }
}
