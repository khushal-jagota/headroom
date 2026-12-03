import Foundation

/// Generation is immutable server start order. Legacy IDs only provide a stable tie break.
enum ReviewActivityInventory {
    static func selectedID(_ activities: [LiveActivityTokens.Activity]) -> String? {
        let newest = activities.max {
            let left = $0.generation ?? 0
            let right = $1.generation ?? 0
            return left == right ? $0.id < $1.id : left < right
        }
        return newest?.state == "active" || newest?.state == "stale" ? newest?.id : nil
    }

    static func snapshot(activities: [LiveActivityTokens.Activity], tokens: [String: String], pushToStart: String?) -> LiveActivityTokens {
        let selected = selectedID(activities)
        return LiveActivityTokens(pushToStart: pushToStart, activities: activities.sorted { $0.id < $1.id },
                                  selectedActivityID: selected, updateToken: selected.flatMap { tokens[$0] })
    }
}

/// One request in flight. Updates that arrive during it retain their order.
struct ReviewActivityReports {
    struct Report: Equatable {
        let snapshot: LiveActivityTokens
        let observedGeneration: Int
    }
    private var pending: [Report] = []
    private var inFlight = false
    private(set) var revision = 0

    mutating func append(_ snapshot: LiveActivityTokens, observedGeneration: Int) {
        let report = Report(snapshot: snapshot, observedGeneration: observedGeneration)
        if pending.last != report { pending.append(report) }
    }
    mutating func next() -> (snapshot: LiveActivityTokens, observedGeneration: Int, revision: Int)? {
        guard !inFlight, let report = pending.first else { return nil }
        inFlight = true
        revision += 1
        return (report.snapshot, report.observedGeneration, revision)
    }
    mutating func finish(success: Bool) {
        guard inFlight else { return }
        if success { pending.removeFirst() }
        inFlight = false
    }
}
