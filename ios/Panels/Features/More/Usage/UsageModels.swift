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
/// `GET /api/conversation/usage/limits`: every machine's saved allowance figures, each with the
/// card it belongs to, and each machine's last allowance read that did not succeed.
struct MachineUsageLimits: Decodable, Sendable {
    let readings: [Reading]
    let failures: [Failure]
    struct Reading: Decodable, Sendable, Identifiable {
        var id: String { machineId + ":" + backendKey }
        let machineId: String
        let machineName: String
        let backendKey: String
        /// The account the machine's card names now.
        let accountLabel: String?
        /// The account the figures were read for, when the card now names another.
        let previousAccountLabel: String?
        /// When the machine last answered for the card.
        let cardReadAt: String?
        /// The last card read since then that the machine did not answer.
        let cardRefreshFailure: CardRefreshFailure?
        let limits: Limits
    }
    struct CardRefreshFailure: Decodable, Sendable { let failedAt: String; let reason: String }
    struct Limits: Decodable, Sendable { let checkedAt: String; let windows: [Window] }
    struct Window: Decodable, Sendable {
        let id: String
        let label: String
        let usedPercent: Double
        let resetsAt: String?
    }
    struct Failure: Decodable, Sendable, Identifiable {
        var id: String { machineId + ":" + backendKey }
        let machineId: String
        let machineName: String
        let backendKey: String
        /// `unavailable`, `unauthenticated` or `failed`.
        let outcome: String
    }
    var backendKeys: [String] {
        var seen = Set<String>()
        return (readings.map(\.backendKey) + failures.map(\.backendKey)).filter { seen.insert($0).inserted }
    }
}

/// The one line every screen says about a backend card, worded as on the web
/// (`web/src/lib/conversation/backendCardLine.ts` and `web/src/lib/usage/machineLimits.ts`).
enum BackendCardLine {
    /// "14:02" today, "Nov 29, 14:02" before today, in the phone's time zone.
    static func readTime(_ text: String, now: Date = .now, calendar: Calendar = .current) -> String {
        guard let date = UsagePresentation.date(text) else { return text }
        return calendar.isDate(date, inSameDayAs: now)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }
    /// "new@example.com · Read at 14:02", leaving out what the card does not know.
    static func line(_ reading: MachineUsageLimits.Reading, now: Date = .now) -> String {
        [reading.accountLabel, reading.cardReadAt.map { "Read at \(readTime($0, now: now))" }]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    /// A sentence when the last card read failed, and one when the figures are the previous account's.
    static func notices(_ reading: MachineUsageLimits.Reading, backend: String, now: Date = .now) -> [String] {
        var notices: [String] = []
        if reading.cardRefreshFailure != nil {
            let shown = reading.cardReadAt.map { "Showing the reading from \(readTime($0, now: now))." } ?? "No reading yet."
            notices.append("\(backend) on \(reading.machineName) could not be read just now. \(shown)")
        }
        if let previous = reading.previousAccountLabel {
            notices.append("\(backend) on \(reading.machineName) now signs in as \(reading.accountLabel ?? "another account"). These figures are from \(previous).")
        }
        return notices
    }
    /// "Codex on Mac 1: not signed in. Showing figures from 2h 5m ago."
    static func failure(_ failure: MachineUsageLimits.Failure, backend: String, readings: [MachineUsageLimits.Reading], now: Date = .now) -> String {
        let words = ["unauthenticated": "not signed in", "failed": "could not reach the provider"][failure.outcome] ?? "limits are not available"
        let good = readings.first { $0.machineId == failure.machineId && $0.backendKey == failure.backendKey }
        let figures = good == nil ? "No figures yet."
            : UsagePresentation.date(good!.limits.checkedAt).map { "Showing figures from \(duration(now.timeIntervalSince($0))) ago." } ?? "Showing its last figures."
        return "\(backend) on \(failure.machineName): \(words). \(figures)"
    }
    /// "2d 3h", "4h 5m" or "6m", as on the web.
    static func duration(_ seconds: TimeInterval) -> String {
        let minutes = Int(max(0, seconds) / 60)
        let days = minutes / 1440, hours = minutes % 1440 / 60, rest = minutes % 60
        if days > 0 { return "\(days)d \(hours)h" }
        if hours > 0 { return "\(hours)h \(rest)m" }
        return "\(rest)m"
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
    func usageLimits() async throws -> MachineUsageLimits { try await get("/api/conversation/usage/limits") }
}

extension APIClient {
    /// Asks one machine for fresh cards and allowance figures. The server keeps what it read,
    /// and a backend that failed shows in the limits read, so the answer itself is not needed.
    func refreshUsageBackends(machineId: String) async throws {
        let (data, response) = try await usageRefreshRequest("/api/conversation/backends/refresh", query: [.init(name: "machine_id", value: machineId)])
        try Self.validate(response, data: data)
    }
    /// Refreshes every available machine at once. An unavailable machine is not asked and keeps
    /// its last figures, so it is only named. Returns one notice per machine that was not read.
    func refreshEveryMachine() async -> [String] {
        let machines: [MachineCatalog.Machine]
        do { machines = (try await get("/api/machines") as MachineCatalog).machines }
        catch { return [ServerReadFailure.note(error) ?? error.localizedDescription] }
        let asked = machines.filter { $0.available ?? true }
        var notices = machines.filter { !($0.available ?? true) }.map { "\($0.name) is unavailable, so its last observation stays." }
        let errors = await withTaskGroup(of: (Int, String?).self) { group in
            for (index, machine) in asked.enumerated() {
                group.addTask {
                    do { try await self.refreshUsageBackends(machineId: machine.machineId); return (index, nil) }
                    catch { return (index, "\(machine.name): \(ServerReadFailure.note(error) ?? error.localizedDescription)") }
                }
            }
            var errors: [(Int, String?)] = []
            for await result in group { errors.append(result) }
            return errors.sorted { $0.0 < $1.0 }.compactMap(\.1)
        }
        notices += errors
        return notices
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
}

enum UsageResources {
    static let limits = ResourceRegistration<MachineUsageLimits>(key: "/api/conversation/usage/limits", versioned: false)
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
