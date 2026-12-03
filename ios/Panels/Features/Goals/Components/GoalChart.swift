import SwiftUI

struct GoalChart: View {
    let block: GoalJSON
    let session: PageSession
    var integrated = false
    var preview = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var active: String?
    @State private var bodyVisible = false
    private var preference: GoalChartPreference { session.preference(block.id) }
    private var supporting: Bool { block["placement"].text == "supporting" }
    @State private var drawnRange: String?
    private var projection: GoalJSON { session.readings?.charts[block.id] ?? .null }
    /// A holder page reads its charts in parts. A chart whose part has not come draws nothing.
    /// An answer without a chart list holds every chart, as from a server before parts.
    private var arrived: Bool {
        guard session.holder != nil else { return true }
        guard let readings = session.readings else { return false }
        return readings.chartIds?.contains(block.id) ?? true
    }
    /// The viewer's choice where this chart offers it, else Month or its smallest unit.
    private var wanted: String { choices.isEmpty ? preference.range : GoalChartPresentation.chosenRange(preference.range, choices.map(\.0)) }
    /// A range still on its way keeps the last drawn one on screen. Nothing empty shows.
    private var range: String {
        let ids = projection["ranges"].array.map(\.id)
        guard projection.kind == "category", !ids.contains(wanted) else { return wanted }
        return drawnRange.flatMap { ids.contains($0) ? $0 : nil } ?? wanted
    }
    private var data: [GoalChartDatum] { GoalChartPresentation.data(block, values: session.readings?.values ?? [], range: range, projection: projection) }
    private var headline: GoalChartHeadline { GoalChartPresentation.headline(block, data: data, active: supporting && !preference.expanded ? nil : active, projection: projection, range: range) }
    /// Each chart offers its own choices. A bound chart's come with its readings.
    private var choices: [(String, String)] { GoalChartPresentation.rangeChoices(block, projection: projection) }
    /// A full chart whose range on screen holds no readings, or only zeros, shows one line, not a flat plot.
    /// No readings is missing data; all zeros is a real reading.
    private var quiet: String? {
        guard !supporting, ["line", "bar"].contains(block.kind) else { return nil }
        let readings = data.flatMap { $0.values.filter { $0.key != "target" }.values }
        guard readings.allSatisfy({ $0 == 0 }) else { return nil }
        return readings.isEmpty ? "No data yet" : "0 in this range"
    }
    private var hasRange: Bool { choices.count > 1 }
    /// The switch has one place on every chart: under the title. A folded supporting chart's
    /// title row is its disclosure button, so its switch heads the chart's open body.
    @ViewBuilder private var rangeSwitch: some View {
        if hasRange {
            GoalRangeSwitch(choices: choices, selection: Binding(get: { projection.kind == "category" ? GoalChartPresentation.categoryRange(projection, range)["id"].string ?? range : range }, set: { value in active = nil; var next = preference; next.range = value; session.remember(block.id, next) }))
        }
    }
    private var color: Color {
        if block.kind == "progress", block["binding"].isNull, let value = headline.value, let target = headline.target, value < target { return PanelsTheme.accent }
        return PanelsTheme.Goal.tone(GoalChartPresentation.tone(block, headline: headline))
    }
    var body: some View {
        if arrived { content }
    }
    private var content: some View {
        VStack(alignment: .leading, spacing: 4) {
            if block.kind == "binary" {
                VStack(alignment: .leading, spacing: 20) {
                    GoalCompletion(done: session.goal?.completed ?? false, status: session.goal?.status ?? "neutral")
                    if !preview, session.goal?.kind == "binary" {
                        Button(session.goal?.completed == true ? "Mark not done" : "Mark done") { Task { await session.save(["completed": .bool(!(session.goal?.completed ?? false))]) } }
                            .font(.footnote).buttonStyle(.bordered).frame(maxWidth: .infinity, alignment: .trailing).disabled(session.busy)
                    }
                }
            } else if !block["manual"].isNull, !block["measure_id"].isNull {
                GoalManualChart(block: block, session: session, integrated: integrated, preview: preview)
            } else {
                chart
            }
            if session.readingsAreStale, !preview, block.kind != "binary" {
                Text("Previous readings · refresh needed").textSelection(.enabled).font(.caption2).foregroundStyle(PanelsTheme.Goal.faint)
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("goal-chart-\(block.id)")
        .onChange(of: range, initial: true) { _, value in drawnRange = value }
    }
    private var chart: some View {
        VStack(alignment: .leading, spacing: 20) {
            if supporting {
                Button { toggle() } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            title; Spacer()
                            Image(systemName: "chevron.down").font(.system(size: 12)).rotationEffect(.degrees(preference.expanded ? 180 : 0))
                                .animation(reduceMotion ? nil : PanelsTheme.Goal.standard, value: preference.expanded)
                        }
                        GoalCounter(block: block, value: headline.value, size: 28).allowsHitTesting(false)
                        comparison
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).systemCopyText((block["title"].string ?? "Reading") + "\n" + GoalChartPresentation.format(block, headline.value)).accessibilityValue(preference.expanded ? "Expanded" : "Collapsed")
            } else {
                title
                rangeSwitch
                if let quiet {
                    if block["binding"]["kind"].text == "dataset" {
                        GoalCounter(block: block, value: headline.value, size: PanelsTheme.Goal.compactReading)
                        comparison
                    }
                    Text(quiet).textSelection(.enabled).font(.footnote).foregroundStyle(PanelsTheme.Goal.faint)
                } else if !["gauge", "time-budget", "allocation"].contains(block.kind) {
                    VStack(alignment: .leading, spacing: 8) {
                        if block.kind == "progress" { Text("Completed").textSelection(.enabled).font(.caption).foregroundStyle(PanelsTheme.Goal.faint) }
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            GoalCounter(block: block, value: headline.value, size: PanelsTheme.Goal.compactReading)
                            if block.kind == "progress", let target = headline.target, target > 0 { Text("of " + GoalChartPresentation.format(block, target)).textSelection(.enabled).font(.body).foregroundStyle(PanelsTheme.Goal.faint) }
                        }
                        if block["stacked"].bool != true || !block["binding"].isNull { comparison }
                    }
                }
            }
            if !supporting || preference.expanded {
                VStack(alignment: .leading, spacing: 20) {
                    if supporting { rangeSwitch }
                    if quiet == nil { plot }
                    if !supporting, quiet == nil, !block["binding"].isNull, ["gauge", "time-budget", "allocation"].contains(block.kind) { comparison }
                    if let caption = block["caption"].string { Text(caption).textSelection(.enabled).font(.caption).foregroundStyle(PanelsTheme.Goal.faint) }
                }.opacity(!supporting || bodyVisible || reduceMotion ? 1 : 0)
                    .transition(supporting && !reduceMotion ? .goalDisclosure : .opacity)
            }
        }
        .modifier(GoalChartContainer(framed: !integrated || supporting))
        .onAppear {
            bodyVisible = preference.expanded
        }
        .task(id: preference.expanded) {
            let open = preference.expanded
            if open { try? await Task.sleep(for: .seconds(reduceMotion ? 0 : PanelsTheme.Goal.delay)) }
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : PanelsTheme.Goal.easeInOut(open ? PanelsTheme.Goal.standardDuration : PanelsTheme.Goal.instantDuration)) { bodyVisible = open }
        }
    }
    @ViewBuilder private var title: some View {
        let label = Text(block["title"].string ?? "Reading").panelsScaledFont(size: supporting ? 14 : 17, weight: .medium).foregroundStyle(supporting ? PanelsTheme.Goal.faint : PanelsTheme.strong)
        if supporting { label } else { label.textSelection(.enabled) }
    }
    @ViewBuilder private var comparison: some View {
        let split = block.kind == "allocation" ? GoalChartPresentation.allocationSummary(block, data: data, projection: projection, range: range) : nil
        let text = split ?? (headline.value == nil ? (supporting ? "Current reading unavailable" : data.contains { !$0.values.filter { $0.key != "target" }.isEmpty } ? "No reading for \(headline.label ?? "this range")" : "No readings yet") : !block["expectation"].isNull && headline.target == nil ? "Expected reading unavailable" : GoalChartPresentation.comparison(block, headline: headline))
        let label = Text((headline.figureLabel.map { $0 + (text.isEmpty ? "" : " · ") } ?? "") + text + (block["aggregate"].text == "sum" && headline.label == nil && headline.value != nil && headline.missingCount > 0 ? " · \(headline.missingCount) missing readings" : ""))
            .font(supporting ? .caption : .footnote).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
        if supporting { label } else { label.textSelection(.enabled) }
    }
    @ViewBuilder private var plot: some View {
        switch block.kind {
        case "gauge":
            if headline.value != nil { GoalGauge(block: block.setting("domain", .array(GoalChartPresentation.domain(block, range: range).map(GoalJSON.number))), headline: headline) }
            else { Text("No readings yet").textSelection(.enabled).foregroundStyle(PanelsTheme.Goal.faint) }
        case "progress": GoalProgressMeter(block: block, headline: headline)
        case "time-budget", "allocation": GoalRing(block: block, data: data, series: GoalChartPresentation.selectedSeries(block, range: range, projection: projection), headline: headline, projection: projection, range: range)
        case "number": EmptyView()
        default: GoalPlot(block: block, data: data, series: GoalChartPresentation.selectedSeries(block, range: range, projection: projection), range: range, active: $active, integerTicks: GoalChartPresentation.hasCountAxis(block, projection: projection, range: range))
        }
    }
    private func toggle() {
        active = nil
        withAnimation(reduceMotion ? nil : PanelsTheme.Goal.disclosure) {
            var next = preference; next.expanded.toggle(); session.remember(block.id, next)
        }
    }
}

struct GoalChartContainer: ViewModifier {
    let framed: Bool
    func body(content: Content) -> some View {
        if framed { content.modifier(GoalPanel()) } else { content }
    }
}
