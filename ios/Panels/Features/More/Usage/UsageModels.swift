import Foundation

// Wire projection of conversation/usage/contracts/usage.py (T3 contract v5).
struct RecordedUsageSummary: Decodable, Sendable {
    let contractVersion: Int
    let readAt: String
    let timeZone: String
    let sinceDay: String
    let untilDay: String
    let buckets: [Bucket]
    let sources: [Source]
    let pricing: Pricing
    struct Tokens: Decodable, Sendable {
        let uncachedInputTokens: Double
        let cachedInputTokens: Double
        let cacheCreationTokens: Double
        let outputTokens: Double
        let reasoningTokens: Double
    }
    struct Bucket: Decodable, Sendable {
        let day: String
        let provider: String
        let totals: Tokens
        let costUsd: Double
        let costSource: String
        let records: Int
        let unpricedRecords: Int
    }
    struct Source: Decodable, Sendable {
        struct Fingerprint: Decodable, Sendable { let hostId: String; let provider: String; let resolvedHomePath: String; let volumeId: String }
        let fingerprint: Fingerprint
        let status: String
        let message: String?
    }
    struct Pricing: Decodable, Sendable { let status: String; let source: String; let fetchedAt: String? }
}
// Presentation data for the existing native Tokens/Cost surfaces.
struct UsageSummary: Sendable {
    let days: Int
    let timezone: String
    let observedAt: String?
    let totals: UsageMetrics
    let providers: [UsageMetrics]
    let periods: [UsagePeriod]
    let sources: [UsageSource]
    let pricingNote: String?
    init(_ wire: RecordedUsageSummary, days: Int) {
        self.days = days; timezone = wire.timeZone; observedAt = wire.readAt
        totals = UsageMetrics(wire.buckets)
        providers = Set(wire.buckets.map(\.provider)).sorted().map { provider in
            UsageMetrics(wire.buckets.filter { $0.provider == provider }, provider: provider)
        }
        let format = DateFormatter(); format.locale = Locale(identifier: "en_US_POSIX")
        var dayCalendar = Calendar(identifier: .gregorian); dayCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
        format.calendar = dayCalendar; format.timeZone = dayCalendar.timeZone
        format.dateFormat = "yyyy-MM-dd"
        let first = format.date(from: wire.sinceDay)
        let dates = (0..<max(1, days)).compactMap { offset in
            first.flatMap { dayCalendar.date(byAdding: .day, value: offset, to: $0) }.map { format.string(from: $0) }
        }
        periods = dates.map { day in
            let buckets = wire.buckets.filter { $0.day == day }
            let value = UsageMetrics(buckets)
            return UsagePeriod(start: day, label: day, totalTokens: value.totalTokens, costUsd: value.costUsd,
                providers: Set(buckets.map(\.provider)).sorted().map { provider in
                    UsageMetrics(buckets.filter { $0.provider == provider }, provider: provider)
                })
        }
        sources = wire.sources.map { source in
            UsageSource(id: [source.fingerprint.hostId, source.fingerprint.provider, source.fingerprint.resolvedHomePath, source.fingerprint.volumeId].joined(separator: "|"),
                        provider: source.fingerprint.provider, host: source.fingerprint.hostId,
                        state: source.status, issues: source.message.map { [$0] } ?? [])
        }
        pricingNote = wire.pricing.status == "fresh" ? nil
            : "Pricing \(wire.pricing.status). Unpriced records are excluded from recorded cost."
    }
}
struct UsageMetrics: Sendable {
    let provider: String?
    let totalTokens: Double?
    let inputTokens: Double?
    let cachedInputTokens: Double?
    let cacheCreationTokens: Double?
    let outputTokens: Double?
    let costUsd: Double?
    let estimatedCostUsd: Double?
    let providerReportedCostUsd: Double?
    let unknownCostRecords: Int
    let recordCount: Int
    init(_ buckets: [RecordedUsageSummary.Bucket], provider: String? = nil) {
        self.provider = provider
        let input = buckets.reduce(0) { $0 + $1.totals.uncachedInputTokens }
        let cached = buckets.reduce(0) { $0 + $1.totals.cachedInputTokens }
        let creation = buckets.reduce(0) { $0 + $1.totals.cacheCreationTokens }
        let output = buckets.reduce(0) { $0 + $1.totals.outputTokens }
        inputTokens = input; cachedInputTokens = cached; cacheCreationTokens = creation; outputTokens = output
        // Reasoning is already part of output; match the web without counting it twice.
        totalTokens = input + cached + creation + output
        costUsd = buckets.reduce(0) { $0 + $1.costUsd }
        estimatedCostUsd = buckets.filter { $0.costSource == "modelPriced" }.reduce(0) { $0 + $1.costUsd }
        providerReportedCostUsd = buckets.filter { $0.costSource == "providerReported" }.reduce(0) { $0 + $1.costUsd }
        unknownCostRecords = buckets.reduce(0) { $0 + $1.unpricedRecords }
        recordCount = buckets.reduce(0) { $0 + $1.records }
    }
}
struct UsagePeriod: Sendable {
    let start: String
    let label: String
    let totalTokens: Double?
    let costUsd: Double?
    let providers: [UsageMetrics]
}
struct UsageSource: Sendable {
    let id: String
    let provider: String
    let host: String
    let state: String
    let issues: [String]
}
/// `GET /api/conversation/usage/accounts`: usage by account, the same reading as the web page
/// and the model popover. Machines never appear.
struct UsageAccounts: Decodable, Sendable {
    let refresh: Refresh
    /// The freshest figures of any account.
    let observedAt: String?
    let accounts: [Account]
    struct Refresh: Decodable, Sendable { let running: Bool; let accountsChecking: Int; let accountsInRun: Int }
    struct Account: Decodable, Sendable, Identifiable {
        var id: String { accountKey }
        let accountKey: String
        let backendKey: String
        let accountLabel: String?
        let plan: String?
        /// Nil: no figures yet.
        let observedAt: String?
        let windows: [Window]
        /// A refresh is asking for this account now.
        let checking: Bool
        /// Every machine's newest refresh for this account failed.
        let failure: Failure?
    }
    struct Window: Decodable, Sendable {
        let id: String
        let label: String
        let usedPercent: Double
        let remainingPercent: Int?
        let resetsAt: String?
        /// The model this limit covers, as "Fable"; nil for the account's own limits.
        let modelScope: String?

        /// Older homes and saved responses carry only the percentage used.
        var displayedPercentLeft: Int {
            remainingPercent ?? Int((100 - min(100, max(0, usedPercent))).rounded())
        }
    }
    struct Failure: Decodable, Sendable {
        /// `unavailable`, `unauthenticated` or `failed`.
        let outcome: String
        /// "not signed in".
        let reason: String
    }
}

extension APIClient {
    func usage(days: Int, now: Date = .now, timeZone: TimeZone = .current) async throws -> UsageSummary {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        func day(_ date: Date) -> String {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
        }
        let start = calendar.date(byAdding: .day, value: -(days - 1), to: now)!
        let wire: RecordedUsageSummary = try await get("/api/conversation/usage/summary", query: [
            .init(name: "sinceDay", value: day(start)),
            .init(name: "untilDay", value: day(now)),
            .init(name: "timeZone", value: timeZone.identifier), .init(name: "resolution", value: "day")])
        guard wire.contractVersion == 5 else { throw APIError(status: 0, message: "Usage format changed. Update the app to read it.") }
        return UsageSummary(wire, days: days)
    }
    func usageAccounts() async throws -> UsageAccounts { try await get("/api/conversation/usage/accounts") }
}

extension APIClient {
    /// The one refresh, as on the web: every machine and account. A second caller joins the run
    /// under way. It answers as the run starts; the accounts read follows the run.
    func refreshUsageAccounts() async throws {
        let (data, response) = try await usageRefreshRequest("/api/conversation/usage/refresh")
        try Self.validate(response, data: data)
    }
    func refreshRecordedUsage() async throws {
        let (data, response) = try await usageRefreshRequest("/api/conversation/usage/rates/refresh")
        try Self.validate(response, data: data)
    }
    private func usageRefreshRequest(_ path: String, query: [URLQueryItem] = []) async throws -> (Data, URLResponse) {
        var request = try self.request(try url(path, query: query))
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        return try await self.data(for: request)
    }
}

enum UsagePresentation {
    static func number(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return value.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
    }
    static func cost(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return value.formatted(.currency(code: "USD"))
    }
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
    static func fraction(_ percent: Double) -> Double { min(1, max(0, percent / 100)) }
    /// The web's warning threshold: 10% or less left.
    static func nearlySpent(_ usedPercent: Double) -> Bool { usedPercent >= 90 }
    /// "5d 8h", "2h 44m", "44m". Nil when the provider names no reset.
    static func resetsIn(_ text: String?, now: Date = .now) -> String? {
        guard let text, let date = date(text) else { return nil }
        let left = max(0, date.timeIntervalSince(now))
        // Round once, then split, so a reset never reads "20h 60m".
        if left >= 86_400 {
            let hours = Int((left / 3_600).rounded())
            return hours % 24 > 0 ? "\(hours / 24)d \(hours % 24)h" : "\(hours / 24)d"
        }
        let minutes = Int((left / 60).rounded())
        if minutes < 60 { return "\(minutes)m" }
        return minutes % 60 > 0 ? "\(minutes / 60)h \(minutes % 60)m" : "\(minutes / 60)h"
    }
    /// "just now", "12 min ago", "3 h ago", "2 d ago".
    static func ago(_ text: String, now: Date = .now) -> String {
        guard let date = date(text) else { return "" }
        let minutes = Int((now.timeIntervalSince(date) / 60).rounded())
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes) min ago" }
        let hours = Int((Double(minutes) / 60).rounded())
        return hours < 48 ? "\(hours) h ago" : "\(Int((Double(hours) / 24).rounded())) d ago"
    }
    /// "Couldn’t refresh · figures from 3 h ago", or the reason when there are no figures.
    static func failureNote(_ account: UsageAccounts.Account, now: Date = .now) -> String? {
        guard let failure = account.failure else { return nil }
        return account.observedAt.map { "Couldn’t refresh · figures from \(ago($0, now: now))" } ?? "Couldn’t refresh · \(failure.reason)"
    }
    /// The line above the ledger: progress while a refresh runs, else the one observed time.
    static func observedLine(_ value: UsageAccounts, now: Date = .now) -> String {
        if value.refresh.running { return "Checking \(value.refresh.accountsChecking) of \(value.refresh.accountsInRun) accounts…" }
        return value.observedAt.map { "Observed \(ago($0, now: now))" } ?? ""
    }
    /// One model's limits in the Sidebar's Usage card, as on the desktop: the account's own
    /// limits first, then each model under its heading. A row drops its " · Model" ending.
    struct WindowGroup {
        let modelScope: String?
        let rows: [(window: UsageAccounts.Window, label: String)]
    }
    /// Groups in the server's order, the unscoped group first; rows keep the server's order.
    static func windowGroups(_ windows: [UsageAccounts.Window]) -> [WindowGroup] {
        var scopes: [String?] = [nil]
        var rows: [String?: [(window: UsageAccounts.Window, label: String)]] = [:]
        for window in windows {
            if !scopes.contains(window.modelScope) { scopes.append(window.modelScope) }
            let ending = window.modelScope.map { " · \($0)" }
            let label = ending.flatMap { window.label.hasSuffix($0) && window.label.count > $0.count ? String(window.label.dropLast($0.count)) : nil } ?? window.label
            rows[window.modelScope, default: []].append((window, label))
        }
        return scopes.compactMap { scope in rows[scope].map { WindowGroup(modelScope: scope, rows: $0) } }
    }
    /// "#d97757" as a number. Nil for anything else.
    static func hexColor(_ hex: String?) -> UInt32? {
        guard let hex, hex.hasPrefix("#"), hex.count == 7 else { return nil }
        return UInt32(hex.dropFirst(), radix: 16)
    }
}

enum UsageResources {
    /// Its revision covers the running refresh, so each account settles as its machines answer.
    static let accounts = ResourceRegistration<UsageAccounts>(key: "/api/conversation/usage/accounts")
    // Only the current selection is retained. A local day can be 23 or 25 hours.
    final class CachedSummary {
        let days: Int
        let timeZone: TimeZone
        let day: DateInterval
        let registration: ResourceRegistration<RecordedUsageSummary>
        init(days: Int, timeZone: TimeZone, day: DateInterval, registration: ResourceRegistration<RecordedUsageSummary>) {
            self.days = days; self.timeZone = timeZone; self.day = day; self.registration = registration
        }
    }
    @MainActor private(set) static var cachedSummary: CachedSummary?
    @MainActor static func summary(days: Int, now: Date = .now, timeZone: TimeZone = .current) -> ResourceRegistration<RecordedUsageSummary> {
        if let cached = cachedSummary, cached.days == days, cached.timeZone == timeZone,
           now >= cached.day.start, now < cached.day.end { return cached.registration }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        func day(_ date: Date) -> String {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
        }
        let start = calendar.date(byAdding: .day, value: -(days - 1), to: now)!
        var parts = URLComponents()
        parts.path = "/api/conversation/usage/summary"
        parts.queryItems = [.init(name: "sinceDay", value: day(start)),
                            .init(name: "untilDay", value: day(now)),
                            .init(name: "timeZone", value: timeZone.identifier), .init(name: "resolution", value: "day")]
        let registration = ResourceRegistration<RecordedUsageSummary>(key: parts.string!, versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds, decode: { data in
            let wire = try APIClient.decoder().decode(RecordedUsageSummary.self, from: data)
            guard wire.contractVersion == 5 else { throw APIError(status: 0, message: "Usage format changed. Update the app to read it.") }
            return wire
        })
        cachedSummary = CachedSummary(days: days, timeZone: timeZone,
                                      day: calendar.dateInterval(of: .day, for: now)!, registration: registration)
        return registration
    }
}
