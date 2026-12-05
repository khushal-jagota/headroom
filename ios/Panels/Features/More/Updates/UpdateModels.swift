import Foundation

/// The native projection of the shared update view contract. The server builds the card's words.
struct PanelsUpdateStatus: Decodable, Sendable {
    let state: String
    let allowedActions: [String]
    let available: Available?
    let attempt: Attempt?
    let appSha: String
    let deadlineAt: String?
    let writesAdmitted: Bool?
    let writePauseReason: String?
    let interruption: Interruption?
    let machines: [Machine]
    /// A server older than the card sends none. The screen then keeps its buttons and a plain title.
    let card: Card?

    struct Interruption: Decodable, Sendable { let stopsAgents: Bool }
    struct Available: Decodable, Sendable {
        struct Compatibility: Decodable, Sendable {
            struct IOS: Decodable, Sendable { let minimumBuild: Int }
            let ios: IOS?
        }
        let appSha: String
        let compatibility: Compatibility?
    }
    struct Attempt: Decodable, Sendable {
        let attemptId: String
        let toSha: String?
        let state: String
        let deadlineAt: String?
        let detail: String?
        let interruption: Interruption?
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
        let experience: Experience?
    }
    struct Experience: Decodable, Sendable {
        struct Failure: Decodable, Sendable {
            let detail: String?
            let previousVersionAvailable: Bool
        }
        struct MachineFailure: Decodable, Sendable {
            let title: String
            let phoneTitle: String
            let phoneLead: String
            let canRetry: Bool
        }
        let copy: Copy
        let failure: Failure?
        let machineFailure: MachineFailure?
    }
    struct Copy: Decodable, Sendable {
        struct Confirm: Decodable, Sendable {
            let title: String, lead: String, interruption: String, cancel: String, action: String
        }
        struct Progress: Decodable, Sendable { let title: String, lead: String }
        struct Failed: Decodable, Sendable {
            let title: String, restored: String, retry: String, `continue`: String, card: String, row: String
        }
        struct Phone: Decodable, Sendable { let update: String, behind: String, testflight: String }
        let confirm: Confirm
        let updating: Progress
        let late: Progress
        let failed: Failed
        let current: String
        let phone: Phone

        // Older servers supply status and actions but have no copy for these views.
        static let legacy = Self(
            confirm: .init(title: "Update Panels?", lead: "Panels restarts and can't be used until it's back.",
                           interruption: "Running agents stop, then pick up again.", cancel: "Cancel", action: "Update"),
            updating: .init(title: "Updating Panels", lead: "Panels reopens by itself when it's done."),
            late: .init(title: "Panels isn't back yet", lead: "It's taking longer than usual. Panels reopens by itself when it's back."),
            failed: .init(title: "The update didn't install", restored: "Panels is back on the version you had.",
                          retry: "Try again", continue: "Continue", card: "Update didn't install", row: "Didn't install"),
            current: "Panels is up to date",
            phone: .init(update: "Update Panels", behind: "Update this app in TestFlight first.", testflight: "Open TestFlight"))
    }
    var title: String { card?.title ?? "Server updates" }
    var needsAttention: Bool { card?.tone == "wrong" }
    var answerKey: String { "\(state):\(attempt?.attemptId ?? "")" }
    var copy: Copy { card?.experience?.copy ?? .legacy }
    var isOffered: Bool { allowedActions.contains("update") && available != nil }
    var canRetryServer: Bool { allowedActions.contains("retry") && attempt != nil }
    var offerTitle: String { isOffered && card == nil ? "Update available" : title }
    var failedMachines: [Machine] { machines.filter { $0.state == "failed" || ($0.state == "unavailable" && $0.attemptId != nil) } }
    var machineFailure: Experience.MachineFailure? {
        if let experience = card?.experience { return experience.machineFailure }
        let failures = failedMachines
        guard let last = failures.last else { return nil }
        let names = failures.count == 1 ? last.name : failures.dropLast().map(\.name).joined(separator: ", ") + " and " + last.name
        let title = failures.count == 1 ? last.name : "\(failures.count) machines"
        return .init(title: title + " didn't update", phoneTitle: names + " didn't update",
                     phoneLead: failures.count == 1 ? "It keeps running the version it had." : "They keep running the version they had.",
                     canRetry: failures.contains(where: \.canRetry))
    }
    var settingsDetail: String? {
        if isOffered { return offerTitle }
        if state == "failed" { return copy.failed.row }
        return machineFailure?.title
    }
    var settingsNeedsAttention: Bool { !isOffered && (state == "failed" || machineFailure != nil) }
    var stopsAgents: Bool { interruption?.stopsAgents ?? false }
    var confirmationMessage: String { copy.confirm.lead + (stopsAgents ? " " + copy.confirm.interruption : "") }
    func phoneIsBehind(_ build: Int?) -> Bool {
        guard let build, let minimum = available?.compatibility?.ios?.minimumBuild else { return false }
        return build < minimum
    }
    static func passedDeadline(_ deadlineAt: String?, now: Date) -> Bool {
        guard let deadlineAt else { return false }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let deadline = formatter.date(from: deadlineAt) ?? ISO8601DateFormatter().date(from: deadlineAt)
        return deadline.map { now >= $0 } ?? false
    }
}

struct PanelsUpdateCover {
    enum Phase: Equatable { case updating, late, failed }
    let phase: Phase
    let title: String
    let lead: String
    var detail: String? = nil
    var retry: String? = nil
    var proceed: String? = nil
}
