import SwiftUI
import Charts

struct UsageView: View {
    @Environment(AppStore.self) private var store
    @State private var metric = "Limits"
    @State private var days = 1
    @State private var provider = "All"
    private var limitsResource: ResourceHandle<MachineUsageLimits> { store.resources.handle(UsageResources.limits) }
    private var summaryResource: ResourceHandle<RecordedUsageSummary> { store.resources.handle(UsageResources.summary(days: days)) }
    private var summary: UsageSummary? { summaryResource.value.map { UsageSummary($0, days: days) } }
    private var machineLimits: MachineUsageLimits? { limitsResource.value }
    /// Providers with limits on any machine, then providers with recorded use.
    private var providers: [String] {
        var seen = Set<String>()
        return ((machineLimits?.backendKeys ?? []) + (summary?.providers.compactMap(\.provider) ?? [])).filter { seen.insert($0).inserted }
    }
    @State private var refreshError: String?
    /// Machines this refresh could not ask, named so their last figures are not taken as new.
    @State private var machineNotices: [String] = []
    private var error: String? { refreshError ?? (metric == "Limits" ? limitsResource.error : summaryResource.error) }
    private var loading: Bool { metric == "Limits" ? machineLimits == nil : summary == nil }
    @State private var refreshing = false
    private let metrics = ["Limits", "Tokens", "Cost"]
    private var selectedMetrics: UsageMetrics? {
        provider == "All" ? summary?.totals : summary?.providers.first { $0.provider == provider }
    }

    var body: some View {
        List {
            Section {
                Picker("Usage", selection: $metric) { ForEach(metrics, id: \.self) { Text($0) } }.accessibleSegmentedPicker().disabled(refreshing)
                Picker("Provider", selection: $provider) {
                    Text("All").tag("All")
                    ForEach(providers, id: \.self) { Text(store.backendLabel($0)).tag($0) }
                }
            }.listRowBackground(PanelsTheme.raised)
            if loading { RingSpinner("Reading usage…") }
            if metric == "Limits" { limits } else { recorded }
            if let error { Section { LoadErrorView(message: error) { await refresh() } } }
        }
        .panelsNavigationTitle("Usage", role: .usage).panelsScreen()
        .resourceDemand(limitsResource, active: metric == "Limits")
        .resourceDemand(summaryResource, active: metric != "Limits")
        .panelsRefreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { Task { await refresh() } } label: {
                    Image(systemName: "arrow.clockwise")
                        .opacity(refreshing ? 0 : 1)
                        .overlay { if refreshing { RingSpinner() } }
                }
                .accessibilityLabel(refreshing ? "Refreshing usage and limits" : "Refresh usage and limits")
                .accessibilityIdentifier("usage.refresh")
                .disabled(refreshing)
            }
        }
        .onChange(of: metric) { _, _ in Haptics.selection() }
        .onChange(of: days) { _, _ in Haptics.selection() }
        .onChange(of: provider) { _, _ in Haptics.selection() }
    }

    private var limits: some View {
        let readings = (machineLimits?.readings ?? []).filter { provider == "All" || $0.backendKey == provider }
        let failures = (machineLimits?.failures ?? []).filter { provider == "All" || $0.backendKey == provider }
        return Group {
            let notices = machineNotices + failures.map { BackendCardLine.failure($0, backend: store.backendLabel($0.backendKey), readings: machineLimits?.readings ?? []) }
            if !notices.isEmpty {
                Section {
                    ForEach(notices, id: \.self) { MoreSelectableText($0, style: .footnote, color: PanelsTheme.muted) }
                }.listRowBackground(PanelsTheme.raised)
            }
            ForEach(readings) { reading in
                let backend = store.backendLabel(reading.backendKey)
                Section {
                    let line = BackendCardLine.line(reading)
                    if !line.isEmpty { MoreSelectableText(line, style: .footnote, color: PanelsTheme.muted) }
                    ForEach(BackendCardLine.notices(reading, backend: backend), id: \.self) {
                        MoreSelectableText($0, style: .footnote, color: PanelsTheme.muted)
                    }
                    ForEach(reading.limits.windows, id: \.id) { window in
                        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                            HStack {
                                MoreSelectableText(window.label, weight: .medium)
                                Spacer()
                                MoreSelectableText("\(window.usedPercent.formatted(.number.precision(.fractionLength(0))))% used", weight: .semibold, monospacedDigits: true)
                            }
                            ProgressView(value: UsagePresentation.fraction(window.usedPercent)).tint(PanelsTheme.accent)
                            if let reset = window.resetsAt.flatMap(UsagePresentation.date) {
                                MoreSelectableText("Resets \(reset.formatted(date: .abbreviated, time: .shortened))", style: .footnote, color: PanelsTheme.muted)
                            }
                        }.padding(.vertical, PanelsTheme.Space.xs)
                    }
                    if reading.limits.windows.isEmpty { MoreSelectableText("No recorded allowance", color: PanelsTheme.muted) }
                    if let date = UsagePresentation.date(reading.limits.checkedAt) {
                        MoreSelectableText("Last read \(date.formatted(date: .abbreviated, time: .shortened))", style: .caption2, color: PanelsTheme.faint)
                    }
                } header: { MoreSelectableText("\(backend) on \(reading.machineName)", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }
                .listRowBackground(PanelsTheme.raised)
            }
        }
    }

    private var recorded: some View {
        Group {
            Section {
                Picker("Period", selection: $days) {
                    Text("Today").tag(1); Text("7 days").tag(7); Text("30 days").tag(30); Text("90 days").tag(90)
                }.accessibleSegmentedPicker().disabled(refreshing)
                VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                    let value = metric == "Cost" ? UsagePresentation.cost(selectedMetrics?.costUsd) : UsagePresentation.number(selectedMetrics?.totalTokens)
                    Text(value)
                        .font(PanelsTheme.TypeScale.title).monospacedDigit().contentTransition(.numericText())
                        .accessibilityHidden(true)
                        .overlay(alignment: .leading) {
                            MoreSelectableText(value, style: .largeTitle, weight: .semibold, color: .clear, monospacedDigits: true)
                        }
                    MoreSelectableText(metric == "Cost" ? "Recorded cost · USD" : "Recorded tokens", style: .footnote, color: PanelsTheme.muted)
                }.padding(.vertical, PanelsTheme.Space.sm)
                if let summary, !summary.periods.isEmpty {
                    Chart(Array(summary.periods.enumerated()), id: \.offset) { index, period in
                        if let value = periodValue(period) {
                            BarMark(x: .value("Period", index), y: .value(metric, value))
                                .foregroundStyle(PanelsTheme.accent).cornerRadius(PanelsTheme.Radius.sm)
                                .accessibilityLabel(period.label)
                                .accessibilityValue(metric == "Cost" ? UsagePresentation.cost(value) : UsagePresentation.number(value))
                        }
                    }.chartXAxis(.hidden).chartYAxis { AxisMarks(position: .leading) }
                        .frame(height: 140).accessibilityLabel("Recorded \(metric.lowercased()) by period")
                    MoreSelectableText("\(summary.periods.first?.label ?? "") – \(summary.periods.last?.label ?? "") · \(summary.timezone)", style: .caption2, color: PanelsTheme.faint)
                }
            }.listRowBackground(PanelsTheme.raised)
            if let totals = selectedMetrics {
                Section {
                    if metric == "Cost" {
                        MoreSelectableValue("Estimated", value: UsagePresentation.cost(totals.estimatedCostUsd))
                        MoreSelectableValue("Provider reported", value: UsagePresentation.cost(totals.providerReportedCostUsd))
                        if totals.unknownCostRecords > 0 { MoreSelectableText("\(totals.unknownCostRecords) records have unknown cost", color: PanelsTheme.muted) }
                        if let note = summary?.pricingNote { MoreSelectableText(note, style: .footnote, color: PanelsTheme.faint) }
                        MoreSelectableText("Recorded server CLI use. Estimates are not a bill.", style: .footnote, color: PanelsTheme.faint)
                    } else {
                        MoreSelectableValue("Input", value: UsagePresentation.number(totals.inputTokens))
                        MoreSelectableValue("Cache read", value: UsagePresentation.number(totals.cachedInputTokens))
                        MoreSelectableValue("Cache write", value: UsagePresentation.number(totals.cacheCreationTokens))
                        MoreSelectableValue("Output", value: UsagePresentation.number(totals.outputTokens))
                    }
                } header: { MoreSelectableText(metric == "Cost" ? "Cost Detail" : "Token Detail", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            }
            if let summary {
                Section {
                    ForEach(summary.sources.filter { provider == "All" || $0.provider == provider }, id: \.id) { source in
                        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                            MoreSelectableValue("\(store.backendLabel(source.provider)) · \(source.host)", value: source.state.capitalized)
                            ForEach(source.issues, id: \.self) { MoreSelectableText($0, style: .footnote, color: PanelsTheme.muted) }
                        }
                    }
                    if let observed = summary.observedAt, let date = UsagePresentation.date(observed) {
                        MoreSelectableText("Last read \(date.formatted(date: .abbreviated, time: .shortened))", style: .caption2, color: PanelsTheme.faint)
                    }
                } header: { MoreSelectableText("Sources", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            }
        }
    }
    private func periodValue(_ period: UsagePeriod) -> Double? {
        if provider == "All" { return metric == "Cost" ? period.costUsd : period.totalTokens }
        let value = period.providers.first { $0.provider == provider }
        return metric == "Cost" ? value?.costUsd : value?.totalTokens
    }
    @MainActor private func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        Haptics.light()
        defer { refreshing = false }
        let client = store.client
        // Every available machine refreshes at once, as on the web. One that fails keeps its last card.
        async let allowanceRead = client.refreshEveryMachine()
        async let recordedRead: Void = client.refreshRecordedUsage()
        var failures: [String] = []
        let notices = await allowanceRead
        guard store.baseURL == client.baseURL else { return }
        do {
            try await recordedRead
        } catch { if let note = ServerReadFailure.note(error) { failures.append(note) } }
        guard store.baseURL == client.baseURL else { return }
        store.resources.invalidate([limitsResource.key, summaryResource.key])
        async let limits: Void = limitsResource.refresh()
        async let summary: Void = summaryResource.refresh()
        _ = await (limits, summary)
        if let failure = limitsResource.error ?? summaryResource.error { failures.append(failure) }
        guard store.baseURL == client.baseURL, !Task.isCancelled else { return }
        machineNotices = notices
        refreshError = failures.isEmpty ? nil : failures.joined(separator: " ")
        if failures.isEmpty && notices.isEmpty { Haptics.success() } else { Haptics.error() }
    }
    @MainActor private func load() async {
        if metric == "Limits" { await limitsResource.refresh() }
        else { await summaryResource.refresh() }
        refreshError = limitsResource.error ?? summaryResource.error
    }
}
