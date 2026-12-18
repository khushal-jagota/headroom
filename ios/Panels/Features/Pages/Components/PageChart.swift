import SwiftUI

struct PageChart: View {
    let block: PageJSON
    let session: PageSession
    var integrated = false
    var preview = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var active: String?
    private var preference: PageChartPreference { session.preference(block.id) }
    private var supporting: Bool { block["placement"].text == "supporting" }
    @State private var drawnRange: String?
    @State private var memo = PageChartMemo()
    private var projection: PageJSON { session.readings?.charts[block.id] ?? .null }
    /// A holder page reads its charts in parts. A chart whose part has not come draws nothing.
    /// An answer without a chart list holds every chart, as from a server before parts.
    private var arrived: Bool {
        guard let readings = session.readings else { return false }
        return readings.chartIds?.contains(block.id) ?? true
    }
    /// The viewer's choice where this chart offers it, else Month or its smallest unit.
    private var wanted: String { choices.isEmpty ? preference.range : PageChartPresentation.chosenRange(preference.range, choices.map(\.0)) }
    /// A range still on its way keeps the last drawn one on screen. Nothing empty shows.
    private var range: String {
        let ids = projection["ranges"].array.map(\.id)
        guard projection.kind == "category", !ids.contains(wanted) else { return wanted }
        return drawnRange.flatMap { ids.contains($0) ? $0 : nil } ?? wanted
    }
    private func key(_ range: String) -> PageChartMemo.Key { .init(readings: session.chartKey, block: block.id, range: range) }
    private var data: [PageChartDatum] { memo.value("data", key(range)) { PageChartPresentation.data(block, values: session.readings?.values ?? [], range: range, projection: projection) } }
    private var series: [PageJSON] { memo.value("series", key(range)) { PageChartPresentation.selectedSeries(block, range: range, projection: projection) } }
    private var headline: PageChartHeadline {
        let shown = supporting && !preference.expanded ? nil : active
        return memo.value("headline:" + (shown ?? ""), key(range)) { PageChartPresentation.headline(block, data: data, active: shown, projection: projection, range: range) }
    }
    /// Each chart offers its own choices. A bound chart's come with its readings.
    private var choices: [(String, String)] { memo.value("choices", key("")) { PageChartPresentation.rangeChoices(block, projection: projection) } }
    /// A full chart whose range on screen holds no readings, or only zeros, shows one line, not a flat plot.
    /// No readings is missing data; all zeros is a real reading.
    private var quiet: String? {
        guard !supporting, ["line", "bar"].contains(block.kind) else { return nil }
        let readings = data.flatMap { $0.values.filter { $0.key != "target" }.values }
        guard readings.allSatisfy({ $0 == 0 }) else { return nil }
        return readings.isEmpty ? "No data yet" : "0 in this range"
    }
    private var hasRange: Bool { choices.count > 1 }
    /// The switch has one place on every chart: under the chart, in reach of the thumb while the
    /// chart stays in view. A folded supporting chart keeps it inside its open body.
    @ViewBuilder private var rangeSwitch: some View {
        if hasRange {
            PageRangeSwitch(choices: choices, selection: Binding(get: { projection.kind == "category" ? PageChartPresentation.categoryRange(projection, range)["id"].string ?? range : range }, set: { value in active = nil; var next = preference; next.range = value; session.remember(block.id, next) }))
        }
    }
    private var color: Color {
        if block.kind == "progress", block["binding"].isNull, let value = headline.value, let target = headline.target, value < target { return PanelsTheme.accent }
        return PanelsTheme.PageKit.tone(PageChartPresentation.tone(block, headline: headline))
    }
    var body: some View {
        if arrived { content }
    }
    private var content: some View {
        VStack(alignment: .leading, spacing: 4) {
            if block.kind == "binary" {
                PageCompletion(done: false, status: "neutral")
            } else if !block["manual"].isNull, !block["measure_id"].isNull {
                PageManualChart(block: block, session: session, integrated: integrated, preview: preview)
            } else {
                chart
            }
            if session.readingsAreStale, !preview, block.kind != "binary" {
                Text("Previous readings · refresh needed").textSelection(.enabled).font(.caption2).foregroundStyle(PanelsTheme.PageKit.faint)
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("page-chart-\(block.id)")
        .onChange(of: range, initial: true) { _, value in drawnRange = value }
    }
    private var chart: some View {
        VStack(alignment: .leading, spacing: supporting ? 0 : 20) {
            if supporting {
                Button { toggle() } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            title; Spacer()
                            Image(systemName: "chevron.down").font(.system(size: 12)).rotationEffect(.degrees(preference.expanded ? 180 : 0))
                                .animation(reduceMotion ? nil : PanelsTheme.PageKit.standard, value: preference.expanded)
                        }
                        PageCounter(block: block, value: headline.value, size: 28).allowsHitTesting(false)
                        comparison
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).systemCopyText((block["title"].string ?? "Reading") + "\n" + PageChartPresentation.format(block, headline.value)).accessibilityValue(preference.expanded ? "Expanded" : "Collapsed")
            } else {
                title
                if let quiet {
                    if block["binding"]["kind"].text == "dataset" {
                        PageCounter(block: block, value: headline.value, size: PanelsTheme.PageKit.compactReading)
                        comparison
                    }
                    Text(quiet).textSelection(.enabled).font(.footnote).foregroundStyle(PanelsTheme.PageKit.faint)
                } else if !["gauge", "time-budget", "allocation"].contains(block.kind) {
                    VStack(alignment: .leading, spacing: 8) {
                        if block.kind == "progress" { Text("Completed").textSelection(.enabled).font(.caption).foregroundStyle(PanelsTheme.PageKit.faint) }
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            PageCounter(block: block, value: headline.value, size: PanelsTheme.PageKit.compactReading)
                            if block.kind == "progress", let target = headline.target, target > 0 { Text("of " + PageChartPresentation.format(block, target)).textSelection(.enabled).font(.body).foregroundStyle(PanelsTheme.PageKit.faint) }
                        }
                        if block["stacked"].bool != true || !block["binding"].isNull { comparison }
                    }
                }
            }
            if supporting {
                PageFold(open: preference.expanded) { chartBody }
            } else {
                chartBody
            }
        }
        .modifier(PageChartContainer(framed: !integrated || supporting))
    }
    private var chartBody: some View {
        VStack(alignment: .leading, spacing: 20) {
            // A held column's popup can reach below the plot, over the range switch.
            if quiet == nil { plot.zIndex(1) }
            if !supporting, quiet == nil, !block["binding"].isNull, ["gauge", "time-budget", "allocation"].contains(block.kind) { comparison }
            rangeSwitch
            if let caption = block["caption"].string { Text(caption).textSelection(.enabled).font(.caption).foregroundStyle(PanelsTheme.PageKit.faint) }
        }
    }
    @ViewBuilder private var title: some View {
        let label = Text(block["title"].string ?? "Reading").panelsScaledFont(size: supporting ? 14 : 17, weight: .medium).foregroundStyle(supporting ? PanelsTheme.PageKit.faint : PanelsTheme.strong)
        if supporting { label } else { label.textSelection(.enabled) }
    }
    @ViewBuilder private var comparison: some View {
        let split = block.kind == "allocation" ? PageChartPresentation.allocationSummary(block, data: data, projection: projection, range: range) : nil
        let text = split ?? (headline.value == nil ? (supporting ? "Current reading unavailable" : data.contains { !$0.values.filter { $0.key != "target" }.isEmpty } ? "No reading for \(headline.label ?? "this range")" : "No readings yet") : !block["expectation"].isNull && headline.target == nil ? "Expected reading unavailable" : PageChartPresentation.comparison(block, headline: headline))
        let label = Text((headline.figureLabel.map { $0 + (text.isEmpty ? "" : " · ") } ?? "") + text + (block["aggregate"].text == "sum" && headline.label == nil && headline.value != nil && headline.missingCount > 0 ? " · \(headline.missingCount) missing readings" : ""))
            .font(supporting ? .caption : .footnote).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
        if supporting { label } else { label.textSelection(.enabled) }
    }
    @ViewBuilder private var plot: some View {
        switch block.kind {
        case "gauge":
            if headline.value != nil { PageGauge(block: block.setting("domain", .array(PageChartPresentation.domain(block, range: range).map(PageJSON.number))), headline: headline) }
            else { Text("No readings yet").textSelection(.enabled).foregroundStyle(PanelsTheme.PageKit.faint) }
        case "progress": PageProgressMeter(block: block, headline: headline)
        case "time-budget", "allocation": PageRing(block: block, data: data, series: series, headline: headline, projection: projection, range: range)
        case "number": EmptyView()
        default: PagePlot(block: block, data: data, series: series, range: range, active: $active, integerTicks: PageChartPresentation.hasCountAxis(block, projection: projection, range: range),
                          showsLegend: projection["split_by_project"].bool != true)
        }
    }
    private func toggle() {
        active = nil
        withAnimation(reduceMotion ? nil : PanelsTheme.PageKit.disclosure) {
            var next = preference; next.expanded.toggle(); session.remember(block.id, next)
        }
    }
}

/// What a chart works out from its readings, kept until the page, its readings or the range change.
/// A press or slide changes only the held column, so each step redraws from these and rebuilds none.
@MainActor final class PageChartMemo {
    struct Key: Equatable { var readings: [Int]; var block: String; var range: String }
    private var slots: [String: (key: Key, value: Any)] = [:]
    func value<Value>(_ slot: String, _ key: Key, _ build: () -> Value) -> Value {
        if let kept = slots[slot], kept.key == key, let value = kept.value as? Value { return value }
        let value = build()
        slots[slot] = (key, value)
        return value
    }
}

struct PageChartContainer: ViewModifier {
    let framed: Bool
    func body(content: Content) -> some View {
        if framed { content.modifier(PagePanel()) } else { content }
    }
}
