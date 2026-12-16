import SwiftUI

private struct PageManualCounter: View {
    let block: PageJSON
    let value: Double?
    var size: CGFloat = 32
    /// The folded summary keeps the unit in the counter; the inline value shows it beside the number.
    var unit = false
    private var displayBlock: PageJSON {
        // The web's inline counter carries no unit; a reading's unit sits beside it (`.unit`).
        unit ? block : block.setting("unit", .string("")).setting("format", (block["format"].isNull ? .object([:]) : block["format"]).setting("suffix", .string("")))
    }
    var body: some View {
        if let literal = PageChartPresentation.manualLiteral(displayBlock, value: value) {
            Text(literal).textSelection(.enabled).font(.system(size: size, weight: .medium)).monospacedDigit()
        } else { PageCounter(block: PageChartPresentation.manualDisplayBlock(displayBlock, value: value), value: value, size: size) }
    }
}

/// The web's inline value (manual-measurements.tsx): the shared rolling counter,
/// so an accepted increment rolls from the old reading to the new one.
struct PageManualValue: View {
    let editor: PageManualEditor
    let block: PageJSON
    var size: CGFloat = 40
    private var current: Double? { editor.state?.value(cumulative: editor.cumulative) }
    var body: some View {
        PageManualCounter(block: block, value: current, size: size).frame(minHeight: size * 1.2)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("page-manual-value-" + block.id)
            .overlay(alignment: .trailing) {
                if block["manual"]["model"].text == "individual_readings", !PageChartPresentation.suffix(block).isEmpty {
                    Text(PageChartPresentation.suffix(block)).textSelection(.enabled).font(.system(size: 20)).foregroundStyle(PanelsTheme.PageKit.faint).fixedSize()
                        .alignmentGuide(.trailing) { $0[.leading] }.offset(y: size * 0.12)
                }
            }
    }
}

struct PageManualChart: View {
    let block: PageJSON
    let session: PageSession
    var integrated = false
    var preview = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var active: String?
    @State private var bodyVisible = false
    private var editor: PageManualEditor { session.manual(block) }
    private var preference: PageChartPreference { session.preference(block.id) }
    private var supporting: Bool { block["placement"].text == "supporting" }
    private var current: Double? { editor.state?.value(cumulative: editor.cumulative) }
    private var target: Double? {
        block["reference"].array.isEmpty ? PageChartPresentation.target(block, range: preference.range) : PageChartPresentation.reference(block, date: editor.cumulative ? editor.state?.latestObservation?["date"].string ?? editor.state?.date ?? "" : editor.state?.date ?? "")
    }
    private var history: [PageJSON] {
        let original = (session.readings?.values ?? []).filter { $0["measure_id"].text != editor.measureID || editor.history[$0["date"].text] == nil }
        return original + Array(editor.history.values)
    }
    private var dates: [String] {
        if !block["ranges"].array.isEmpty { return PageChartPresentation.data(block, values: history, range: preference.range).map(\.id) }
        guard let day = editor.state?.currentDate, let today = PagePresentation.calendarDate(day) else { return [] }
        return (0..<7).map { PagePresentation.day(today.addingTimeInterval(Double($0 - 6) * 86400)) }
    }
    private var data: [PageChartDatum] {
        dates.map { day in
            let observation = history.first { $0["measure_id"].text == editor.measureID && $0["date"].text == day }
            var point = PageChartDatum(id: day, label: PageManualBars.dayMonth(day))
            point.values["actual"] = observation?["value"].number
            point.values["target"] = block["reference"].array.isEmpty ? target : PageChartPresentation.reference(block, date: day)
            return point
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if supporting {
                Button {
                    withAnimation(reduceMotion ? nil : PanelsTheme.PageKit.disclosure) { var next = preference; next.expanded.toggle(); session.remember(block.id, next) }
                } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack { title; Spacer(); Image(systemName: "chevron.down").font(.system(size: 12)).rotationEffect(.degrees(preference.expanded ? 180 : 0)).animation(reduceMotion ? nil : PanelsTheme.PageKit.standard, value: preference.expanded) }
                        PageManualCounter(block: block, value: current, size: 28, unit: true).allowsHitTesting(false)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).systemCopyText((block["title"].string ?? "Reading") + "\n" + PageChartPresentation.format(block, current)).accessibilityValue(preference.expanded ? "Expanded" : "Collapsed")
            } else { title }
            if !supporting || preference.expanded {
                VStack(alignment: .leading, spacing: 16) {
                    if editor.cumulative {
                        PageManualGauge(block: block, editor: editor, current: current, target: target, preview: preview)
                        HStack(spacing: 12) {
                            Text(completion).textSelection(.enabled).font(.system(size: 11)).foregroundStyle(PageManualBars.textToneColor(block, current, target))
                            Spacer(minLength: 0)
                            increments
                        }.frame(minHeight: 40)
                    } else {
                        HStack(alignment: .center, spacing: 8) {
                            if preview { PageManualCounter(block: block, value: current, size: 40) }
                            else { PageManualValue(editor: editor, block: block) }
                            Spacer(minLength: 8)
                            if block["manual"]["model"].text == "daily_quota" { increments }
                        }.frame(minHeight: 48).padding(.bottom, 8)
                        let pick: ((String) -> Void)? = preview ? nil : { date in Task { await editor.refresh(date: date) } }
                        if block["manual"]["model"].text == "daily_quota" {
                            PageManualBars(block: block, data: data, today: editor.state?.currentDate, selected: editor.state?.date, active: $active, select: pick)
                        } else {
                            PagePlot(block: block.setting("kind", .string("line")), data: data, series: [], range: preference.range, active: $active, manual: true, select: pick)
                        }
                    }
                    if !block["ranges"].array.isEmpty {
                        PageRangeSwitch(choices: block["ranges"].array.map { ($0.id, $0["label"].text) }, selection: Binding(get: { preference.range }, set: { range in
                            var next = preference; next.range = range; session.remember(block.id, next)
                            if !editor.cumulative, let date = PageChartPresentation.data(block, values: history, range: range).last?.id { Task { await editor.refresh(date: date) } }
                        }))
                    }
                }.opacity(!supporting || bodyVisible || reduceMotion ? 1 : 0).transition(supporting && !reduceMotion ? .pageDisclosure : .opacity)
            }
            PageManualFailure(editor: editor)
        }.modifier(PageChartContainer(framed: !integrated || supporting))
            .task(id: preference.expanded) {
                let open = preference.expanded
                if open { try? await Task.sleep(for: .seconds(reduceMotion ? 0 : PanelsTheme.PageKit.delay)) }
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : PanelsTheme.PageKit.easeInOut(open ? PanelsTheme.PageKit.standardDuration : PanelsTheme.PageKit.instantDuration)) { bodyVisible = open }
            }
            .task(id: session.readings?.revision) { await editor.refresh() }
    }
    /// The web's completion line under a cumulative gauge.
    private var completion: String {
        guard let current, let target, PageChartPresentation.tone(block, headline: .init(value: current, target: target)) == "good" else { return "" }
        if current == target { return "Target reached" }
        if PageChartPresentation.direction(block) == "atmost" { return PageChartPresentation.comparison(block, headline: .init(value: current, target: target)) }
        return PageChartPresentation.number(current - target, decimals: 20, trim: true) + " beyond target"
    }
    @ViewBuilder private var title: some View {
        let label = Text(block["title"].string ?? "Reading").panelsScaledFont(size: supporting ? 14 : 17, weight: .medium).foregroundStyle(supporting ? PanelsTheme.PageKit.faint : PanelsTheme.strong)
        if supporting { label } else { label.textSelection(.enabled) }
    }
    @ViewBuilder private var increments: some View {
        if !preview {
            HStack(spacing: 4) {
                ForEach(Array(block["manual"]["increments"].array.enumerated()), id: \.offset) { index, entry in
                    if let delta = entry.number {
                        Button((delta > 0 ? "+" : "") + PageChartPresentation.number(delta, decimals: 6, trim: true)) {
                            Haptics.play(.tap)
                            Task { await editor.write(delta: delta); await session.refresh() }
                        }.buttonStyle(PageAddButtonStyle(primary: index == 0)).disabled(editor.state == nil)
                    }
                }
            }
        }
    }
}

/// The web's add buttons: the first one inverted, each pressing to 97% at once.
private struct PageAddButtonStyle: ButtonStyle {
    let primary: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: 15)).monospacedDigit()
            .foregroundStyle(primary ? PanelsTheme.ink : PanelsTheme.text)
            .padding(8).frame(minWidth: 40, minHeight: 40)
            .background(primary ? PanelsTheme.strong : PanelsTheme.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(PanelsTheme.border))
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(enabled ? 1 : 0.35)
            .transaction { $0.animation = nil }
    }
}

struct PageManualFailure: View {
    let editor: PageManualEditor
    var body: some View {
        Group {
            if let error = editor.error {
                VStack(alignment: .leading, spacing: 8) {
                    Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.error)
                    HStack {
                        if editor.pending != nil, !editor.conflicted { Button("Retry save") { retry() } }
                        else if editor.pending == nil { Button("Retry") { Task { await editor.refresh() } } }
                        Button("Discard edit") { Task { await editor.discard() } }
                    }.disabled(editor.busy)
                }.font(.footnote)
            }
        }
        // A reading the owner wrote failed to save; a failed read stays silent.
        .onChange(of: editor.error) { _, error in if error != nil, editor.pending != nil { Haptics.play(.error) } }
    }
    /// A retry that fails for the same reason leaves the reason unchanged, so it plays here.
    private func retry() {
        let shown = editor.error
        Task {
            await editor.retry()
            if editor.error == nil { Haptics.play(.success) } else if editor.error == shown { Haptics.play(.error) }
        }
    }
}

/// The web's manual daily bars (manual-measurements.tsx): bars against a scale from
/// zero to the largest reading or target, each changing height and colour over 0.24 s.
struct PageManualBars: View {
    let block: PageJSON
    let data: [PageChartDatum]
    let today: String?
    let selected: String?
    @Binding var active: String?
    var select: ((String) -> Void)? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var title: String { block["title"].string ?? "Reading" }
    private var minimum: Double { min(0, data.compactMap { $0.values["target"] }.min() ?? 0, data.compactMap { $0.values["actual"] }.min() ?? 0) }
    private var maximum: Double { max(0, data.compactMap { $0.values["target"] }.max() ?? 0, data.compactMap { $0.values["actual"] }.max() ?? 0) }
    private var span: Double { maximum - minimum == 0 ? 1 : maximum - minimum }
    private var target: Double? { block["reference"].array.isEmpty ? data.compactMap({ $0.values["target"] }).first : nil }
    static func compact(_ number: Double) -> String {
        let magnitude = abs(number)
        for (limit, suffix) in [(1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")] where magnitude >= limit {
            let scaled = number / limit
            return PageChartPresentation.number(scaled, decimals: abs(scaled) < 10 ? 1 : 0, trim: true) + suffix
        }
        return PageChartPresentation.number(number, decimals: magnitude < 10 ? 1 : 0, trim: true)
    }
    /// The web's manual dates: "29 Oct".
    static func dayMonth(_ day: String) -> String {
        let parts = PagePresentation.date(day).split(separator: " ")
        return parts.count == 2 ? "\(parts[1]) \(parts[0])" : day
    }
    static func textToneColor(_ block: PageJSON, _ value: Double?, _ target: Double?) -> Color {
        switch PageChartPresentation.tone(block, headline: .init(value: value, target: target)) {
        case "good": PanelsTheme.success
        case "attention": PanelsTheme.PageKit.attention
        case "bad": PanelsTheme.error
        default: PanelsTheme.accent
        }
    }
    static func toneColor(_ block: PageJSON, _ value: Double?, _ target: Double?) -> Color {
        switch PageChartPresentation.tone(block, headline: .init(value: value, target: target)) {
        case "good": PanelsTheme.PageKit.chartGood
        case "attention": PanelsTheme.PageKit.chartAttention
        case "bad": PanelsTheme.PageKit.chartBad
        default: PanelsTheme.PageKit.chartPrimary
        }
    }
    var body: some View {
        GeometryReader { geometry in
            let plot = geometry.size.height - 24, width = geometry.size.width - 32
            ZStack(alignment: .topLeading) {
                grid(plot: plot, width: width)
                HStack(spacing: 4) {
                    ForEach(data) { datum in bar(datum, plot: plot) }
                }.frame(width: width)
                if let index = data.firstIndex(where: { $0.id == active }) {
                    let share = (Double(index) + 0.5) / Double(max(1, data.count))
                    inspection(data[index])
                        .alignmentGuide(.leading) { $0.width * share }
                        .offset(x: width * share, y: 8).allowsHitTesting(false)
                }
            }
        }
        .frame(height: 220)
        .background { if active != nil { PageInspectionDismissal { active = nil } } }
        .accessibilityElement(children: .contain).accessibilityLabel("\(title) by date")
    }
    private func y(_ value: Double, plot: CGFloat) -> CGFloat { plot * (1 - (value - minimum) / span) }
    private func grid(plot: CGFloat, width: CGFloat) -> some View {
        var lines: [(String, Double, String, Bool)] = []
        if !block["reference"].array.isEmpty || target == nil || (maximum - (target ?? 0)) / span > 0.09 { lines.append(("max", maximum, Self.compact(maximum), false)) }
        if let target { lines.append(("target", target, (target - minimum) / span > 0.08 ? Self.compact(target) : "", true)) }
        lines.append(("zero", 0, "0", false))
        if minimum < 0 { lines.append(("min", minimum, Self.compact(minimum), false)) }
        return Canvas { context, _ in
            for (_, value, label, dashed) in lines {
                let at = y(value, plot: plot) + 8
                context.stroke(Path { $0.move(to: .init(x: 0, y: at)); $0.addLine(to: .init(x: width, y: at)) }, with: .color(dashed ? PanelsTheme.faint : PanelsTheme.border), style: StrokeStyle(lineWidth: 1, dash: dashed ? [3, 3] : []))
                context.draw(Text(label).font(.system(size: 11)).monospacedDigit().foregroundStyle(PanelsTheme.faint), at: CGPoint(x: width + 8, y: at), anchor: .leading)
            }
        }.frame(height: plot + 16).offset(y: -8).allowsHitTesting(false)
            .overlay(alignment: .trailing) { Color.clear.frame(width: 32).contentShape(Rectangle()).systemCopyText(lines.map { $0.2 }.filter { !$0.isEmpty }.joined(separator: "\n")) }
    }
    private func bar(_ datum: PageChartDatum, plot: CGFloat) -> some View {
        let value = datum.values["actual"], picked = selected == datum.id
        let height = value == nil || value == 0 ? 2 : abs(value!) / span * plot
        return Button {
            active = datum.id
            select?(datum.id)
        } label: {
            VStack(spacing: 0) {
                ZStack(alignment: .bottom) {
                    Color.clear
                    Group {
                        if value == nil {
                            Path { $0.move(to: .zero); $0.addLine(to: .init(x: 1000, y: 0)) }.stroke(PanelsTheme.faint, style: StrokeStyle(lineWidth: 1, dash: [3, 3])).frame(height: 1).clipped()
                        } else {
                            UnevenRoundedRectangle(topLeadingRadius: 6, topTrailingRadius: 6).fill(Self.toneColor(block, value, datum.values["target"]))
                        }
                    }
                    .frame(maxWidth: 32).frame(height: height)
                    .opacity(1)
                    .overlay { if picked { UnevenRoundedRectangle(topLeadingRadius: 6, bottomLeadingRadius: 2, bottomTrailingRadius: 2, topTrailingRadius: 6).stroke(PanelsTheme.text, lineWidth: 2).padding(-4) } }
                    .offset(y: -(min(0, value ?? 0) - minimum) / span * plot)
                    .animation(reduceMotion ? nil : PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.standardDuration), value: value)
                    .animation(reduceMotion ? nil : PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.standardDuration), value: span)
                }.frame(height: plot).padding(.horizontal, 4)
                Text(datum.id == today ? "Today" : PagePresentation.date(datum.id).split(separator: " ").last.map(String.init) ?? datum.label)
                    .font(.system(size: 11)).foregroundStyle(picked ? PanelsTheme.strong : PanelsTheme.faint).frame(height: 24)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityLabel("\(PagePresentation.date(datum.id)), \(value.map { PageChartPresentation.format(block, $0) + " " + title.lowercased() } ?? "no reading")")
            .accessibilityAddTraits(picked ? .isSelected : [])
    }
    private func inspection(_ datum: PageChartDatum) -> some View {
        let value = datum.values["actual"], target = datum.values["target"]
        return VStack(alignment: .leading, spacing: 4) {
            Text(Self.dayMonth(datum.id)).textSelection(.enabled).font(.system(size: 11)).foregroundStyle(PanelsTheme.text).padding(.bottom, 2)
            row(title, value.map { PageChartPresentation.format(block, $0) } ?? "No reading", Self.toneColor(block, value, target), dashed: false)
            if let target { row("Target", PageChartPresentation.format(block, target), PanelsTheme.faint, dashed: true) }
        }
        .padding(.vertical, 10).padding(.horizontal, 12)
        .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(PanelsTheme.border))
        .shadow(color: Color(red: 10 / 255, green: 9 / 255, blue: 8 / 255).opacity(0.45), radius: 10, y: 8)
        .fixedSize()
    }
    private func row(_ label: String, _ value: String, _ color: Color, dashed: Bool) -> some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 10, height: 2.5).opacity(dashed ? 0.8 : 1)
            Text(label).textSelection(.enabled).foregroundStyle(PanelsTheme.text).lineLimit(1)
            Spacer(minLength: 8)
            Text(value).textSelection(.enabled).fontWeight(.medium).foregroundStyle(PanelsTheme.strong).monospacedDigit()
        }.font(.system(size: 13))
    }
}

/// The web's cumulative ring (GaugeVisual, `.radial`): the fill runs along the dial on
/// the smooth spring, changing colour with it, around the inline value.
private struct PageManualGauge: View {
    let block: PageJSON
    let editor: PageManualEditor
    let current: Double?
    let target: Double?
    let preview: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var fraction: Double {
        guard let target else { return 0 }
        return target == 0 ? (current == 0 ? 1 : 0) : (current ?? 0) / target
    }
    var body: some View {
        GeometryReader { geometry in
            let scale = geometry.size.width / 100
            ZStack(alignment: .top) {
                PageGaugeArcShape().stroke(PageManualBars.toneColor(block, current, target).opacity(0.13), style: StrokeStyle(lineWidth: 9 * scale, lineCap: .round))
                PageGaugeArcShape().trim(from: 0, to: max(0, min(1, fraction)))
                    .stroke(PageManualBars.toneColor(block, current, target), style: StrokeStyle(lineWidth: 9 * scale, lineCap: .round))
                    .opacity(current == nil || target == nil || fraction <= 0 ? 0 : 1)
                    .animation(reduceMotion ? nil : PanelsTheme.PageKit.smooth, value: fraction)
                    .animation(reduceMotion ? nil : PanelsTheme.PageKit.smooth, value: PageChartPresentation.tone(block, headline: .init(value: current, target: target)))
                VStack(spacing: 4) {
                    Group {
                        if preview { PageManualCounter(block: block, value: current, size: 40) }
                        else { PageManualValue(editor: editor, block: block) }
                    }.frame(maxWidth: geometry.size.width * 0.65)
                    if let target { Text("of " + PageChartPresentation.number(target, decimals: 20, trim: true)).textSelection(.enabled).font(.system(size: 13)).foregroundStyle(PanelsTheme.faint) }
                }.frame(width: geometry.size.width, height: geometry.size.width)
            }
        }
        .aspectRatio(100 / 90, contentMode: .fit)
        .frame(maxWidth: 232)
        .padding(.vertical, 24)
        .frame(maxWidth: .infinity)
    }
}

private struct PageGaugeArcShape: Shape {
    func path(in rect: CGRect) -> Path { PageGaugeGeometry.arc(1, scale: rect.width / 100) }
}
