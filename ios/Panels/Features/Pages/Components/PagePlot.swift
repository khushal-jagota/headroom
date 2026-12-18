import SwiftUI

private struct PlotVector: VectorArithmetic {
    var values: [Double]
    static var zero: Self { .init(values: []) }
    static func + (a: Self, b: Self) -> Self { .init(values: (0..<max(a.values.count, b.values.count)).map { (a.values.indices.contains($0) ? a.values[$0] : 0) + (b.values.indices.contains($0) ? b.values[$0] : 0) }) }
    static func - (a: Self, b: Self) -> Self { a + .init(values: b.values.map { -$0 }) }
    mutating func scale(by rhs: Double) { values = values.map { $0 * rhs } }
    var magnitudeSquared: Double { values.reduce(0) { $0 + $1 * $1 } }
}

/// All ranges share sampled x coordinates, so changes morph from the drawn line.
private struct PlotLine: Shape {
    var samples: PlotVector
    var valid: [Bool]
    var fill = false
    var animatableData: PlotVector { get { samples } set { samples = newValue } }
    func path(in rect: CGRect) -> Path {
        var path = Path(); var started = false; var startX: CGFloat = 0; var lastX: CGFloat = 0
        for index in samples.values.indices {
            let x = CGFloat(index) / CGFloat(max(1, samples.values.count - 1)) * rect.width
            guard valid.indices.contains(index), valid[index] else {
                if fill, started { path.addLine(to: .init(x: lastX, y: rect.height)); path.addLine(to: .init(x: startX, y: rect.height)); path.closeSubpath() }
                started = false; continue
            }
            let point = CGPoint(x: x, y: rect.height * (1 - samples.values[index]))
            if !started { path.move(to: point); startX = x; started = true } else { path.addLine(to: point) }
            lastX = x
        }
        if fill, started { path.addLine(to: .init(x: lastX, y: rect.height)); path.addLine(to: .init(x: startX, y: rect.height)); path.closeSubpath() }
        return path
    }
}

/// Touch inspection must coexist with the enclosing page's vertical pan. A
/// zero-duration press observes the finger without claiming the scroll gesture.
struct PageLineInspection: UIViewRepresentable {
    let changed: (CGPoint) -> Void
    let ended: (Bool) -> Void
    let scrolling: () -> Void
    let copyText: String
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UIView {
        let view = UIView(); view.backgroundColor = .clear
        let press = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.touch(_:)))
        press.minimumPressDuration = 0; press.allowableMovement = .greatestFiniteMagnitude
        press.cancelsTouchesInView = false; press.delegate = context.coordinator
        view.addGestureRecognizer(press)
        SystemTextCopyInteraction.install(on: view, text: copyText) { [weak coordinator = context.coordinator] in
            coordinator?.copiedReadout = true
        }
        return view
    }
    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.owner = self
        SystemTextCopyInteraction.install(on: view, text: copyText) { [weak coordinator = context.coordinator] in
            coordinator?.copiedReadout = true
        }
    }
    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var owner: PageLineInspection
        private var origin = CGPoint.zero
        private var isScrolling = false
        var copiedReadout = false
        init(_ owner: PageLineInspection) { self.owner = owner }
        @objc func touch(_ press: UILongPressGestureRecognizer) {
            let point = press.location(in: press.view)
            switch press.state {
            case .began:
                origin = point; isScrolling = false; copiedReadout = false; owner.changed(point)
            case .changed:
                if abs(point.y - origin.y) > 12 && abs(point.y - origin.y) > abs(point.x - origin.x) { isScrolling = true }
                if isScrolling { owner.scrolling() } else { owner.changed(point) }
            case .ended: owner.ended(!isScrolling && !copiedReadout)
            case .cancelled, .failed: owner.ended(false)
            default: break
            }
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
    }
}

struct PagePlot: View {
    let block: PageJSON
    let data: [PageChartDatum]
    let series: [PageJSON]
    let range: String
    @Binding var active: String?
    var integerTicks = false
    var manual = false
    /// A chart split by project shows no legend: each project is known by its colour, and a press names it.
    var showsLegend = true
    var select: ((String) -> Void)? = nil
    /// The value scale, worked out once per drawing: every bar segment and grid line reads it.
    private let bounds: (Double, Double)
    init(block: PageJSON, data: [PageChartDatum], series: [PageJSON], range: String, active: Binding<String?>, integerTicks: Bool = false, manual: Bool = false, showsLegend: Bool = true, select: ((String) -> Void)? = nil) {
        self.block = block; self.data = data; self.series = series; self.range = range; _active = active
        self.integerTicks = integerTicks; self.manual = manual; self.showsLegend = showsLegend; self.select = select
        bounds = Self.bounds(block, data: data, range: range)
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var revealed = false
    @State private var hidden: Set<String> = []
    @State private var columnLabels = PageColumnLabels()
    private var keys: [String] {
        var result = series.enumerated().map { PageChartPresentation.seriesKey($0.element, $0.offset) }
        if !block["measure_id"].isNull || result.isEmpty { result = ["actual"] }
        if data.contains(where: { $0.values["target"] != nil }) { result.append("target") }
        return result
    }
    private static func bounds(_ block: PageJSON, data: [PageChartDatum], range: String) -> (Double, Double) {
        let explicit = PageChartPresentation.domain(block, range: range)
        if explicit.count == 2, explicit[1] > explicit[0] { return (explicit[0], explicit[1]) }
        var values = data.flatMap { $0.values.values }
        if block["stacked"].bool == true {
            values += data.flatMap { datum -> [Double] in
                let parts = datum.values.filter { $0.key != "target" }.values
                return [parts.filter { $0 > 0 }.reduce(0, +), parts.filter { $0 < 0 }.reduce(0, +)]
            }
        }
        let scale = PageLineGeometry.scale(low: values.min() ?? 0, high: values.max() ?? 1)
        return (scale.0, scale.1)
    }
    private var ticks: [Double] { allTicks.filter { !integerTicks || abs($0.rounded() - $0) < 1e-8 } }
    private var allTicks: [Double] {
        let explicit = PageChartPresentation.domain(block, range: range)
        if explicit.count == 2, explicit[1] > explicit[0] { return (0...4).map { explicit[0] + (explicit[1] - explicit[0]) * Double($0) / 4 } }
        return PageLineGeometry.scale(low: bounds.0, high: bounds.1).2
    }
    /// `step` is the step a project's colour takes (DESIGN.md, "Colour steps"); other colours ignore it.
    private func color(_ key: String, index: Int, datum: PageChartDatum? = nil, step: ColourStep = .lit) -> Color {
        if key == "target" { return PanelsTheme.PageKit.reference }
        if let name = datum?.color { return PanelsTheme.PageKit.seriesColor(name, index: index, composed: true, step: step) }
        if block["stacked"].bool == true || series.count > 1 || index > 0 || !block["binding"].isNull && block.kind != "bar" {
            return PanelsTheme.PageKit.seriesColor(series.indices.contains(index) ? series[index]["color"].string : nil, index: index, composed: block.kind == "bar", step: step)
        }
        if !block["expectation"].isNull || !block["binding"].isNull {
            return datum?.comparison.map { $0 ? PanelsTheme.PageKit.chartGood : PanelsTheme.PageKit.chartTone(block["below_target_tone"].string ?? "bad") } ?? PanelsTheme.muted
        }
        let headline = PageChartPresentation.headline(block, data: data, active: datum?.id, range: range)
        return headline.target == nil ? PanelsTheme.PageKit.chartPrimary : PanelsTheme.PageKit.chartTone(PageChartPresentation.tone(block, headline: headline))
    }
    private func samples(_ key: String) -> (PlotVector, [Bool]) {
        let limits = bounds
        let positions = data.enumerated().map { $0.element.position ?? Double($0.offset) / Double(max(1, data.count - 1)) }
        let samples = PageLineGeometry.samples(values: data.map { $0.values[key] }, positions: positions, breaks: data.map { key == "target" && $0.breakBefore }, smooth: key != "target" || block["expectation"].isNull)
        return (.init(values: samples.map { hidden.contains(key) ? 0 : (($0 ?? limits.0) - limits.0) / (limits.1 - limits.0) }), samples.map { $0 != nil })
    }
    private var lineSeries: [PageLineSeries] {
        keys.enumerated().map { index, key in
            let label = key == "target" ? (!block["expectation"].isNull ? "Expected" : "Target") : series.indices.contains(index) ? series[index]["name"].text : (block["series"].array.first?["name"].string ?? (manual ? "Reading" : "Current"))
            // A manual reading line keeps the accent as its own colour; comparisons colour only the stroke.
            return PageLineSeries(key: key, label: label, color: manual && key != "target" ? PanelsTheme.PageKit.chartPrimary : key == "target" && manual ? PanelsTheme.faint : color(key, index: index), stops: lineStops(key, index: index), dashed: key == "target", area: index == 0 && key != "target",
                                  smooth: key != "target" || block["expectation"].isNull, values: data.map { $0.values[key] }, breaks: data.map { key == "target" && $0.breakBefore })
        }
    }
    /// Stroke colours along x: compared against the target sample by sample, or by each dated comparison.
    private func lineStops(_ key: String, index: Int) -> [Gradient.Stop]? {
        guard key != "target", index == 0, block["binding"].isNull, data.contains(where: { $0.values["target"] != nil }) || manual else { return nil }
        let positions = data.enumerated().map { $0.element.position ?? Double($0.offset) / Double(max(1, data.count - 1)) }
        if block["measure_id"].isNull && block["expectation"].isNull {
            let actual = PageLineGeometry.samples(values: data.map { $0.values[key] }, positions: positions, breaks: data.map { _ in false }, smooth: true)
            let target = PageLineGeometry.samples(values: data.map { $0.values["target"] }, positions: positions, breaks: data.map(\.breakBefore), smooth: block["expectation"].isNull)
            return actual.indices.compactMap { at -> Gradient.Stop? in
                guard let value = actual[at] else { return nil }
                let good = target[at].map { PageChartPresentation.direction(block) == "atmost" ? value <= $0 : value >= $0 } ?? true
                return .init(color: good ? PanelsTheme.PageKit.chartGood : PanelsTheme.PageKit.chartTone(block["below_target_tone"].string ?? "bad"), location: Double(at) / Double(max(1, actual.count - 1)))
            }
        }
        return data.enumerated().map { index, datum in Gradient.Stop(color: color(key, index: 0, datum: datum), location: positions[index]) }
    }
    private var manualDomain: [Double]? {
        guard manual else { return nil }
        let readings = data.compactMap { $0.values["actual"] }, targets = data.compactMap { $0.values["target"] }
        return [min(0, (targets + readings).min() ?? 0), max(0, (targets + readings).max() ?? 0)]
    }
    var body: some View {
        VStack(spacing: 12) {
            if block.kind == "bar" { barPlot.zIndex(1) } else {
                PageLineChart(data: data, series: lineSeries, hidden: hidden, height: manual ? 196 : CGFloat(block["plot_height"].number ?? Double(PanelsTheme.PageKit.plotHeight)),
                              domain: manualDomain ?? { let explicit = PageChartPresentation.domain(block, range: range); return explicit.count == 2 && explicit[1] > explicit[0] ? explicit : nil }(),
                              integerTicks: integerTicks, title: block["title"].string ?? "Reading",
                              formatTick: { PageChartPresentation.axisTick(block, $0) }, formatValue: { PageChartPresentation.format(block, $0) },
                              pointColor: { line, datum in color(line.key, index: keys.firstIndex(of: line.key) ?? 0, datum: datum) },
                              active: $active, select: select, revealAtOnce: manual)
                    .accessibilityIdentifier("page-plot-\(block.id)")
            }
            if !manual, showsLegend { legend }
        }
    }
    private var barPlot: some View {
        GeometryReader { geometry in
            ZStack(alignment: .topLeading) {
                grid
                bars
                if keys.contains("target") {
                    let target = samples("target")
                    PlotLine(samples: target.0, valid: target.1).stroke(PanelsTheme.PageKit.reference, style: .init(lineWidth: 1.3, dash: [4, 5])).allowsHitTesting(false)
                        .animation(reduceMotion ? nil : manual ? PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.standardDuration) : PanelsTheme.PageKit.bars, value: data)
                }
                if let index = data.firstIndex(where: { $0.id == active }) {
                    PageTipPlacement(center: (Double(index) + 0.5) / Double(max(1, data.count))) {
                        // Only the place moves on the spring. The rows swap at once, so old and new never overlap.
                        inspection(data[index]).transaction { $0.animation = nil }
                    }
                        .animation(reduceMotion ? nil : PanelsTheme.PageKit.snappy, value: active)
                        .transition(.opacity)
                        .allowsHitTesting(false)
                }
            }
            .padding(.trailing, 32).padding(.bottom, 22)
            .contentShape(Rectangle())
            // Under the popup, which can reach down over them.
            .background(alignment: .bottom) { axisLabels.padding(.trailing, 32) }
        }.frame(height: CGFloat(block["plot_height"].number ?? Double(PanelsTheme.PageKit.plotHeight)))
            .accessibilityElement(children: .contain).accessibilityLabel(block["title"].string ?? "Reading chart")
            .accessibilityIdentifier("page-plot-\(block.id)")
            .onAppear { reveal() }
    }
    private func reveal() {
        guard !revealed else { return }
        withAnimation(reduceMotion ? nil : block.kind == "bar" ? PanelsTheme.PageKit.bars : PanelsTheme.PageKit.reveal) { revealed = true }
    }
    private var grid: some View {
        GeometryReader { geometry in
            ForEach(ticks, id: \.self) { tick in
                let fraction = (bounds.1 - tick) / (bounds.1 - bounds.0)
                Group {
                    Rectangle().fill(PanelsTheme.PageKit.grid).frame(height: 1).offset(y: geometry.size.height * fraction)
                    Text(PageChartPresentation.axisTick(block, tick)).textSelection(.enabled)
                        .font(.system(size: 9)).foregroundStyle(PanelsTheme.faint).frame(width: 30, alignment: .leading)
                        .offset(x: geometry.size.width + 6, y: geometry.size.height * fraction - 6)
                }
            }
        }.transaction { $0.animation = nil } // Chart.js redraws its scale at once; only the bars move.
    }
    private var axisLabels: some View {
        HStack {
            Text(data.first?.label ?? "").textSelection(.enabled)
            Spacer()
            if data.count > 2 { Text(data[data.count / 2].label).textSelection(.enabled); Spacer() }
            if data.count > 1 { Text(data.last?.label ?? "").textSelection(.enabled) }
        }.font(.system(size: 9)).foregroundStyle(PanelsTheme.faint).lineLimit(1)
    }
    private var bars: some View {
        GeometryReader { geometry in
            let gaps = PageChartPresentation.barGaps(width: geometry.size.width, count: data.count)
            let labels = columnLabels.labels(data, names: keys.map(name), format: block["format"], hidden: hidden, read: barLabel)
            // A stacked column's corners: at most 6 pt, and a quarter of its width, so a thin column stays a bar.
            let radius = min(6, (geometry.size.width - gaps.bars * CGFloat(max(0, data.count - 1))) / CGFloat(max(1, data.count)) / 4)
            HStack(alignment: .bottom, spacing: gaps.bars) {
                ForEach(data) { datum in
                    // While a column is held, a project's bars step instead of fading: the held
                    // column to its fill step, the others to their deep step. Other bars fade to 45%.
                    let step: ColourStep = active == nil ? .lit : active == datum.id ? .fill : .deep
                    ZStack(alignment: .bottom) {
                        let barKeys = keys.filter { $0 != "target" }
                        if block["stacked"].bool == true {
                            let zero = geometry.size.height * bounds.1 / (bounds.1 - bounds.0)
                            let up = stack(Array(barKeys.enumerated()).filter { (datum.values[$0.element] ?? 0) > 0 }, datum: datum, in: geometry.size.height)
                            let down = stack(Array(barKeys.enumerated()).filter { (datum.values[$0.element] ?? 0) < 0 }, datum: datum, in: geometry.size.height)
                            let upHeight = up.last?.reach ?? 0, downHeight = down.last?.reach ?? 0
                            VStack(spacing: 0) {
                                ZStack(alignment: .bottom) {
                                    ForEach(up.reversed()) { piece in Rectangle().fill(color(piece.id, index: piece.index, datum: datum, step: step)).frame(height: piece.reach) }
                                }.frame(height: upHeight).clipShape(UnevenRoundedRectangle(topLeadingRadius: min(radius, upHeight), topTrailingRadius: min(radius, upHeight)))
                                ZStack(alignment: .top) {
                                    ForEach(down.reversed()) { piece in Rectangle().fill(color(piece.id, index: piece.index, datum: datum, step: step)).frame(height: piece.reach) }
                                }.frame(height: downHeight).clipShape(UnevenRoundedRectangle(bottomLeadingRadius: min(radius, downHeight), bottomTrailingRadius: min(radius, downHeight)))
                            }.offset(y: zero + downHeight - geometry.size.height)
                        } else {
                            HStack(alignment: .bottom, spacing: gaps.series) {
                                ForEach(Array(barKeys.enumerated()), id: \.element) { index, key in
                                    let value = datum.values[key]
                                    UnevenRoundedRectangle(topLeadingRadius: (value ?? 0) >= 0 ? 6 : 0, bottomLeadingRadius: (value ?? 0) < 0 ? 6 : 0, bottomTrailingRadius: (value ?? 0) < 0 ? 6 : 0, topTrailingRadius: (value ?? 0) >= 0 ? 6 : 0).fill(value == nil ? PanelsTheme.faint : color(key, index: index, datum: datum, step: step))
                                        .frame(height: value == nil || value == 0 ? 2 : height(value, in: geometry.size.height))
                                        .offset(y: -geometry.size.height * (min(0, value ?? 0) - bounds.0) / (bounds.1 - bounds.0))
                                        .opacity(hidden.contains(key) ? 0 : 1)
                                }
                            }
                        }
                    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                        .compositingGroup()
                        .opacity(active == nil || active == datum.id || projectColumn(datum) ? 1 : 0.45)
                        .transition(.asymmetric(insertion: .modifier(active: PageBarGrowth(fraction: 0), identity: PageBarGrowth(fraction: 1)), removal: .identity))
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(labels[datum.id] ?? datum.label)
                        .accessibilityAddTraits(active == datum.id ? .isSelected : [])
                }
            }.scaleEffect(x: 1, y: revealed || reduceMotion || manual ? 1 : 0, anchor: .bottom)
                .animation(reduceMotion ? nil : manual ? PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.standardDuration) : PanelsTheme.PageKit.bars, value: data)
                .overlay {
                    // Press and hold a column to read it; slide to move across columns; release to clear.
                    PageColumnHold(count: data.count) { index in
                        active = index.flatMap { data.indices.contains($0) ? data[$0].id : nil }
                    }
                }
        }
    }
    /// A column of a chart split by project: one project's bar, or one part per project.
    private func projectColumn(_ datum: PageChartDatum) -> Bool {
        PanelsTheme.PageKit.projectColour(datum.color) != nil || series.contains { PanelsTheme.PageKit.projectColour($0["color"].string) != nil }
    }
    /// What VoiceOver reads for a column: its label, then the rows its popup shows.
    private func barLabel(_ datum: PageChartDatum) -> String {
        let rows = PageChartPresentation.inspectionKeys(keys, values: datum.values, hidden: hidden)
        let parts = rows.map { name($0) + " " + PageChartPresentation.format(block, datum.values[$0]) }
        return ([datum.label] + (parts.isEmpty ? ["None"] : parts)).joined(separator: ", ")
    }
    private func name(_ key: String) -> String {
        let index = keys.firstIndex(of: key) ?? 0
        return key == "target" ? (!block["expectation"].isNull ? "Expected" : "Target") : series.indices.contains(index) ? series[index]["name"].text : "Current"
    }
    /// One side of a stacked column, from the zero line out. Each piece reaches from the zero line to
    /// its far edge and the farthest is painted first, so neighbours meet on one edge and no seam
    /// shows between them. A hidden series adds nothing.
    private func stack(_ parts: [(offset: Int, element: String)], datum: PageChartDatum, in plot: CGFloat) -> [StackPiece] {
        var reach: CGFloat = 0
        return parts.map { part in
            reach += hidden.contains(part.element) ? 0 : height(datum.values[part.element], in: plot)
            return StackPiece(id: part.element, index: part.offset, reach: reach)
        }
    }
    private struct StackPiece: Identifiable { let id: String; let index: Int; let reach: CGFloat }
    private func height(_ value: Double?, in height: CGFloat) -> CGFloat { max(0, abs(value ?? 0) / (bounds.1 - bounds.0) * height) }
    /// The held column's popup, in the line chart's popup style. It is as wide as what it
    /// holds, and lists only the parts with a reading other than 0.
    private func inspection(_ datum: PageChartDatum) -> some View {
        let rows = PageChartPresentation.inspectionKeys(keys, values: datum.values, hidden: hidden)
        return VStack(alignment: .leading, spacing: 4) {
            Text(datum.label).font(.system(size: 11)).foregroundStyle(PanelsTheme.muted).lineLimit(1).monospacedDigit().padding(.bottom, 2)
            ForEach(rows, id: \.self) { key in
                let index = keys.firstIndex(of: key) ?? 0
                HStack(spacing: 8) {
                    if key == "target" { Capsule().fill(color(key, index: index, datum: datum)).frame(width: 10, height: 2.5) }
                    else { RoundedRectangle(cornerRadius: 2).fill(color(key, index: index, datum: datum)).frame(width: 8, height: 8) }
                    Text(name(key))
                        .foregroundStyle(PanelsTheme.muted).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 8)
                    Text(PageChartPresentation.format(block, datum.values[key])).fontWeight(.medium).foregroundStyle(PanelsTheme.strong).monospacedDigit().lineLimit(1)
                }.font(.system(size: 13))
            }
            if rows.isEmpty { Text("None").font(.system(size: 13)).foregroundStyle(PanelsTheme.muted) }
        }
        .padding(.vertical, 10).padding(.horizontal, 12)
        .background(PanelsTheme.PageKit.raised, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(PanelsTheme.PageKit.grid))
        .shadow(color: Color(red: 10 / 255, green: 9 / 255, blue: 8 / 255).opacity(0.45), radius: 10, y: 8)
    }
    private var legend: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) { legendItems }
            VStack(alignment: .leading, spacing: 4) { legendItems }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
    @ViewBuilder private var legendItems: some View {
        ForEach(Array(keys.enumerated()), id: \.element) { index, key in
            Button {
                withAnimation(reduceMotion ? nil : PanelsTheme.PageKit.smooth) {
                    if hidden.contains(key) { hidden.remove(key) } else { hidden.insert(key) }
                }
            } label: {
                HStack(spacing: 5) {
                    if block.kind == "bar" { RoundedRectangle(cornerRadius: 3).fill(color(key, index: index)).frame(width: 8, height: 8) }
                    else { Capsule().fill(color(key, index: index)).frame(width: 14, height: 2) }
                    Text(key == "target" ? (!block["expectation"].isNull ? "Expected" : "Target") : series.indices.contains(index) ? series[index]["name"].text : "Current")
                }.font(.system(size: 10)).foregroundStyle(PanelsTheme.PageKit.faint).opacity(hidden.contains(key) ? 0.4 : 1)
            }.buttonStyle(.plain).systemCopyText(key == "target" ? (!block["expectation"].isNull ? "Expected" : "Target") : series.indices.contains(index) ? series[index]["name"].text : "Current").accessibilityValue(hidden.contains(key) ? "Hidden" : "Visible")
        }
    }
}

/// What VoiceOver reads for each bar column, kept until the readings change. A press or slide
/// moves only the held column, so its steps format none of them again.
@MainActor private final class PageColumnLabels {
    private var source: (data: [PageChartDatum], names: [String], format: PageJSON, hidden: Set<String>)?
    private var labels: [String: String] = [:]
    func labels(_ data: [PageChartDatum], names: [String], format: PageJSON, hidden: Set<String>, read: (PageChartDatum) -> String) -> [String: String] {
        if let source, source.data == data, source.names == names, source.format == format, source.hidden == hidden { return labels }
        source = (data, names, format, hidden)
        labels = Dictionary(data.map { ($0.id, read($0)) }, uniquingKeysWith: { first, _ in first })
        return labels
    }
}

/// Chart.js starts a bar it has not drawn before at the baseline.
private struct PageBarGrowth: ViewModifier {
    let fraction: Double
    func body(content: Content) -> some View { content.scaleEffect(x: 1, y: fraction, anchor: .bottom) }
}

/// Places the popup at its natural width, at most 220 points and never wider than the plot,
/// centred on the held column and kept inside the plot. The centre moves on the spring.
private struct PageTipPlacement: Layout, Animatable {
    var center: Double
    var animatableData: Double { get { center } set { center = newValue } }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let tip = subviews.first else { return }
        let width = min(tip.sizeThatFits(.unspecified).width, 220, bounds.width)
        let size = tip.sizeThatFits(ProposedViewSize(width: width, height: nil))
        let x = min(max(0, bounds.width * center - size.width / 2), max(0, bounds.width - size.width))
        tip.place(at: CGPoint(x: bounds.minX + x, y: bounds.minY + 4), anchor: .topLeading, proposal: ProposedViewSize(size))
    }
}

/// Press and hold over a bar plot. The hold begins after a short still press, so a swipe
/// still scrolls the page; once it begins, the page stops scrolling and a sideways slide
/// moves between columns. Reports the held column, or nil when the finger lifts.
struct PageColumnHold: UIViewRepresentable {
    let count: Int
    let changed: (Int?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UIView {
        let view = UIView(); view.backgroundColor = .clear
        let hold = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.hold(_:)))
        hold.minimumPressDuration = 0.3; hold.allowableMovement = 10; hold.delegate = context.coordinator
        view.addGestureRecognizer(hold)
        return view
    }
    func updateUIView(_ view: UIView, context: Context) { context.coordinator.owner = self }
    /// A plot removed during a hold clears its column, as a release does.
    static func dismantleUIView(_ view: UIView, coordinator: Coordinator) {
        guard coordinator.holding else { return }
        let changed = coordinator.owner.changed
        coordinator.reset()
        DispatchQueue.main.async { changed(nil) }
    }
    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var owner: PageColumnHold
        private var held: Int?
        /// The page's scroll pans that saw this touch. A hold that begins cancels them.
        private var pans: [WeakPan] = []
        init(_ owner: PageColumnHold) { self.owner = owner }
        var holding: Bool { held != nil }
        func reset() { pans = []; held = nil }
        private func column(_ press: UIGestureRecognizer) -> Int? {
            guard let view = press.view, view.bounds.width > 0, owner.count > 0 else { return nil }
            let x = min(max(0, press.location(in: view).x), view.bounds.width - 0.5)
            return Int(x / view.bounds.width * CGFloat(owner.count))
        }
        @objc func hold(_ press: UILongPressGestureRecognizer) {
            switch press.state {
            case .began:
                for pan in pans.compactMap(\.pan) { pan.isEnabled = false; pan.isEnabled = true }
                pans = []
                held = column(press); Haptics.play(.snap); owner.changed(held)
            case .changed:
                let next = column(press)
                if next != held { held = next; Haptics.play(.selection); owner.changed(next) }
            case .ended, .cancelled, .failed:
                reset(); owner.changed(nil)
            default: break
            }
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            // A new touch starts a fresh list; a touch that became a scroll never reaches `.ended`.
            if gestureRecognizer.state == .possible { pans = [] }
            Haptics.prepare(.snap)
            return true
        }
        /// The page keeps scrolling until the hold begins.
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            if let pan = other as? UIPanGestureRecognizer, !pans.contains(where: { $0.pan === pan }) { pans.append(WeakPan(pan: pan)) }
            return true
        }
        struct WeakPan { weak var pan: UIPanGestureRecognizer? }
    }
}
