import SwiftUI
import Charts

struct UsageView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(AppStore.self) private var store
    @State private var metric = "Limits"
    @State private var days = 1
    @State private var provider = "All"
    private var accountsResource: ResourceHandle<UsageAccounts> { store.resources.handle(UsageResources.accounts) }
    private var summaryResource: ResourceHandle<RecordedUsageSummary> { store.resources.handle(UsageResources.summary(days: days)) }
    private var summary: UsageSummary? { summaryResource.value.map { UsageSummary($0, days: days) } }
    private var accounts: UsageAccounts? { accountsResource.value }
    /// Providers with recorded use. Limits shows every account, with no filter.
    private var providers: [String] {
        var seen = Set<String>()
        return (summary?.providers.compactMap(\.provider) ?? []).filter { seen.insert($0).inserted }
    }
    @State private var refreshError: String?
    private var error: String? { refreshError ?? (metric == "Limits" ? accountsResource.error : summaryResource.error) }
    private var loading: Bool { metric == "Limits" ? accounts == nil : summary == nil }
    @State private var refreshing = false
    /// The refresh runs here, or one started anywhere else is still running.
    private var busy: Bool { refreshing || (metric == "Limits" && accounts?.refresh.running == true) }
    /// Accounts that just answered say "Updated" for a moment. This follows the server's answers.
    @State private var updatedAccounts: Set<String> = []
    @State private var checkingAccounts: [String: Bool] = [:]
    private var checkingNow: [String: Bool] {
        Dictionary((accounts?.accounts ?? []).map { ($0.accountKey, $0.checking) }, uniquingKeysWith: { first, _ in first })
    }
    private let metrics = ["Limits", "Tokens", "Cost"]
    private var selectedMetrics: UsageMetrics? {
        provider == "All" ? summary?.totals : summary?.providers.first { $0.provider == provider }
    }

    var body: some View {
        List {
            Section {
                Picker("Usage", selection: $metric) { ForEach(metrics, id: \.self) { Text($0) } }.accessibleSegmentedPicker().disabled(refreshing)
                if metric != "Limits" {
                    Picker("Provider", selection: $provider) {
                        Text("All").tag("All")
                        ForEach(providers, id: \.self) { Text(store.backendLabel($0)).tag($0) }
                    }
                }
            }.listRowBackground(PanelsTheme.raised)
            // A first read that fails says why in the spinner's place. A failed refresh of rows
            // already shown says so below them, so no row moves.
            if loading { ReadPlaceholder(label: "Reading usage…", error: error) { await refresh() } }
            if metric == "Limits" { limits } else { recorded }
            if let error, !loading { Section { LoadErrorView(message: error) { await refresh() } } }
        }
        .panelsNavigationTitle("Usage", role: .usage).panelsScreen()
        .resourceDemand(accountsResource, active: metric == "Limits")
        .resourceDemand(summaryResource, active: metric != "Limits")
        .panelsRefreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { Haptics.play(.press); Task { await refresh(announcesResult: true) } } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                        .labelStyle(.titleAndIcon)
                        .symbolEffect(.rotate, isActive: busy)
                }
                .accessibilityLabel("Refresh")
                .accessibilityIdentifier("usage.refresh")
                .disabled(busy)
            }
        }
        .onChange(of: metric) { _, _ in Haptics.play(.selection) }
        .onChange(of: days) { _, _ in Haptics.play(.selection) }
        .onChange(of: provider) { _, _ in Haptics.play(.selection) }
        .onChange(of: checkingNow) { _, now in noteAnswers(now) }
    }

    private var limits: some View {
        let now = Date.now
        return Group {
            if let accounts {
                Section {
                    ForEach(accounts.accounts) { account in
                        UsageLedgerAccount(account: account, backend: store.backendLabel(account.backendKey),
                                           color: UsagePresentation.hexColor(store.drivers?.driver(account.backendKey)?.accentColor).map(PanelsTheme.providerColor) ?? PanelsTheme.accent,
                                           updated: updatedAccounts.contains(account.accountKey), now: now)
                    }
                    if accounts.accounts.isEmpty {
                        MoreSelectableText("No account reports limits yet. Refresh to read them.", color: PanelsTheme.muted)
                    }
                } header: {
                    MoreSelectableText(UsagePresentation.observedLine(accounts, now: now), style: .footnote, color: PanelsTheme.muted, monospacedDigits: true)
                }
                .listRowBackground(PanelsTheme.raised)
            }
        }
    }
    /// An account whose check ended without a failure says "Updated" for a moment.
    private func noteAnswers(_ now: [String: Bool]) {
        let answered = Set(now.filter { checkingAccounts[$0.key] == true && !$0.value }.keys)
        let fine = answered.filter { key in accounts?.accounts.first { $0.accountKey == key }?.failure == nil }
        checkingAccounts = now
        guard !fine.isEmpty else { return }
        withAnimation(reduceMotion ? nil : PanelsSpring.state.animation) { updatedAccounts.formUnion(fine) }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1800))
            withAnimation(reduceMotion ? nil : PanelsSpring.state.animation) { updatedAccounts.subtract(fine) }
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
    /// Pull to refresh keeps the system's own feedback; the toolbar button plays its outcome.
    @MainActor private func refresh(announcesResult: Bool = false) async {
        guard !busy else { return }
        refreshing = true
        if announcesResult { Haptics.prepare(.success) }
        defer { refreshing = false }
        let client = store.client
        var failures: [String] = []
        do {
            if metric == "Limits" {
                // The one refresh, as on the web. It answers as the run starts. Each account
                // then settles on the ledger as its machines answer, through the change signal.
                try await client.refreshUsageAccounts()
            } else {
                try await client.refreshRecordedUsage()
            }
        } catch { if let note = ServerReadFailure.note(error) { failures.append(note) } }
        guard store.baseURL == client.baseURL else { return }
        if metric == "Limits" {
            store.resources.invalidate([accountsResource.key])
            await accountsResource.refresh()
            if let failure = accountsResource.error { failures.append(failure) }
        } else {
            store.resources.invalidate([summaryResource.key])
            await summaryResource.refresh()
            if let failure = summaryResource.error { failures.append(failure) }
        }
        guard store.baseURL == client.baseURL, !Task.isCancelled else { return }
        refreshError = failures.isEmpty ? nil : failures.joined(separator: " ")
        if announcesResult { Haptics.play(failures.isEmpty ? .success : .error) }
    }
    @MainActor private func load() async {
        if metric == "Limits" { await accountsResource.refresh() }
        else { await summaryResource.refresh() }
        refreshError = accountsResource.error ?? summaryResource.error
    }
}

/// One account of the ledger, as on the web: a header, then each window with its bar, the
/// percent left and the reset. While its account is checked, the bars are empty and the old
/// numbers are dimmed. When it answers, each bar appears once at its value.
struct UsageLedgerAccount: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let account: UsageAccounts.Account
    let backend: String
    let color: Color
    let updated: Bool
    let now: Date
    @Environment(\.dynamicTypeSize) private var typeSize
    private let titleFont: Font = .body.weight(.semibold)
    private let rowFont: Font = .subheadline
    private let noteFont: Font = .footnote

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the name takes its own line, and the email and plan wrap under it.
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: PanelsTheme.Space.sm) {
                        ConversationBackendMark(backend: account.backendKey)
                        Text(backend).font(titleFont)
                        Spacer(minLength: PanelsTheme.Space.sm)
                        accountStatus
                    }
                    if let label = account.accountLabel { Text(label).font(rowFont).foregroundStyle(PanelsTheme.faint) }
                    if let plan = account.plan { Text(plan).font(noteFont).foregroundStyle(PanelsTheme.faint) }
                }
            } else {
                HStack(spacing: PanelsTheme.Space.sm) {
                    ConversationBackendMark(backend: account.backendKey)
                    Text(backend).font(titleFont).lineLimit(1)
                    if let label = account.accountLabel {
                        Text(label).font(rowFont).foregroundStyle(PanelsTheme.faint).lineLimit(1).truncationMode(.middle)
                    }
                    if let plan = account.plan { Text(plan).font(noteFont).foregroundStyle(PanelsTheme.faint).lineLimit(1) }
                    Spacer(minLength: PanelsTheme.Space.sm)
                    accountStatus
                }
            }
            if account.observedAt == nil && account.checking {
                HStack(spacing: PanelsTheme.Space.md) {
                    RoundedRectangle(cornerRadius: PanelsTheme.Radius.sm).fill(PanelsTheme.recessed).frame(width: 64, height: 10)
                    Spacer()
                    bar(nil)
                    Text("—").font(rowFont).foregroundStyle(PanelsTheme.faint).frame(minWidth: 68, alignment: .trailing)
                }
            } else if account.observedAt == nil || account.windows.isEmpty {
                Text("No figures for this account yet.").font(rowFont).foregroundStyle(PanelsTheme.faint)
            } else {
                ForEach(account.windows, id: \.id) { window in row(window) }
            }
        }
        .padding(.vertical, PanelsTheme.Space.xs)
        .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: account.checking)
        .accessibilityElement(children: .combine)
    }

    /// Checking, a failure note, or Updated, at the header's trailing edge.
    @ViewBuilder private var accountStatus: some View {
        if account.checking {
            RingSpinner(size: .compact, color: PanelsTheme.muted).accessibilityLabel("Checking")
        } else if let note = UsagePresentation.failureNote(account, now: now) {
            Text(note).font(noteFont).foregroundStyle(PanelsTheme.error).multilineTextAlignment(.trailing)
        } else if updated {
            Text("Updated").font(noteFont).foregroundStyle(PanelsTheme.faint).transition(.opacity)
        }
    }

    private func row(_ window: UsageAccounts.Window) -> some View {
        let left = window.displayedPercentLeft
        let spent = !account.checking && UsagePresentation.nearlySpent(window.usedPercent)
        let names = VStack(alignment: .leading, spacing: 2) {
            Text(window.label).font(rowFont).foregroundStyle(PanelsTheme.muted).lineLimit(1)
            if let reset = UsagePresentation.resetsIn(window.resetsAt, now: now) {
                Text("resets \(reset)").font(noteFont).foregroundStyle(PanelsTheme.faint).monospacedDigit()
            }
        }
        // The figure takes the width its text needs, so a large text size never clips it.
        let figure = HStack(spacing: PanelsTheme.Space.md) {
            bar(account.checking ? nil : (fraction: Double(left) / 100, spent: spent))
            Text("\(left)% left")
                .font(rowFont.weight(.medium)).monospacedDigit()
                .foregroundStyle(spent ? PanelsTheme.error : account.checking ? PanelsTheme.faint : PanelsTheme.text)
                .fixedSize().frame(minWidth: 68, alignment: .trailing)
        }
        return Group {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the figure moves under the window's name.
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) { names; figure }
            } else {
                HStack(spacing: PanelsTheme.Space.md) { names; Spacer(minLength: PanelsTheme.Space.sm); figure }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(window.label), \(left)% left")
    }

    /// The track, and the fill once the account has answered.
    private func bar(_ value: (fraction: Double, spent: Bool)?) -> some View {
        Capsule().fill(PanelsTheme.recessed)
            .frame(width: 56, height: 4)
            .overlay(alignment: .leading) {
                if let value {
                    Capsule().fill(value.spent ? PanelsTheme.error : color)
                        .frame(width: 56 * value.fraction, height: 4)
                        .transition(.opacity)
                }
            }
    }
}
