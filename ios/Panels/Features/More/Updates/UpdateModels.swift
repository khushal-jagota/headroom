import Foundation

/// The native projection of the shared update view contract. The server builds the card's words.
struct PanelsUpdateStatus: Decodable, Sendable {
    let state: String
    let allowedActions: [String]
    let available: Available?
    let attempt: Attempt?
    let appSha: String
    let deadlineAt: String?
    let machines: [Machine]
    /// A server older than the card sends none. The screen then keeps its buttons and a plain title.
    let card: Card?

    struct Available: Decodable, Sendable { let appSha: String }
    struct Attempt: Decodable, Sendable {
        let attemptId: String
        let toSha: String?
        let state: String
    }
    struct Machine: Decodable, Sendable, Identifiable {
        let machineId: String
        let name: String
        let state: String
        let attemptId: String?
        let detail: String?
        let canRetry: Bool
        /// The server's words for this row. Only card rows carry them.
        let label: String?
        var id: String { machineId }
    }
    struct Card: Decodable, Sendable {
        struct Impact: Decodable, Sendable { let sentence: String; let agents: [String] }
        let title: String
        let tone: String
        let detail: String?
        let impact: Impact?
        let warnings: [String]
        let machines: [Machine]
    }
    var title: String { card?.title ?? "Server updates" }
    var needsAttention: Bool { card?.tone == "wrong" }
    var answerKey: String { "\(state):\(attempt?.attemptId ?? "")" }
    func expectedRestart(now: Date, starting: Bool = false) -> Bool {
        guard state == "updating" || starting, let deadlineAt else { return false }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let deadline = formatter.date(from: deadlineAt) ?? ISO8601DateFormatter().date(from: deadlineAt)
        return deadline.map { now < $0 } ?? false
    }
}
