import Foundation

struct Principal: Codable, Hashable, Sendable { let kind: String; let id: String }
/// What a conversation's agent is doing now. The server decides it; a screen only picks
/// words and marks for it.
enum ConversationActivity: String, Codable, Sendable {
    case starting, working, waitingForYou = "waiting_for_you", background, idle, failed
    /// The agent holds work: a screen shows it as busy.
    var holdsWork: Bool { self != .idle && self != .failed }
}
/// A conversation's mark: what its agent is doing, and whether a message waits for the owner.
struct ConversationSignal: Codable, Equatable, Sendable {
    let activity: ConversationActivity
    let messageForOwner: Bool
    var working: Bool { activity.holdsWork }
    init(activity: ConversationActivity, messageForOwner: Bool) {
        self.activity = activity
        self.messageForOwner = messageForOwner
    }
    private enum CodingKeys: String, CodingKey { case working, messageForOwner, activity }
    private enum RowKeys: String, CodingKey { case conversationSignal, conversationActivity }
    /// The wire's signal carries only `working`; a saved signal also carries its activity.
    /// Without an activity, as from an older server, `working` reads as working or idle.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messageForOwner = try c.decode(Bool.self, forKey: .messageForOwner)
        if let saved = try? c.decodeIfPresent(ConversationActivity.self, forKey: .activity) { activity = saved }
        else { activity = try c.decode(Bool.self, forKey: .working) ? .working : .idle }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(working, forKey: .working)
        try c.encode(messageForOwner, forKey: .messageForOwner)
        try c.encode(activity, forKey: .activity)
    }
    /// A row's `conversation_signal`, read with the `conversation_activity` the server sends
    /// beside it. An older server sends no activity, or this build cannot name it: the signal
    /// alone then decides.
    static func row(from decoder: Decoder) throws -> ConversationSignal? {
        let c = try decoder.container(keyedBy: RowKeys.self)
        guard let signal = try c.decodeIfPresent(ConversationSignal.self, forKey: .conversationSignal) else { return nil }
        guard let activity = try? c.decodeIfPresent(ConversationActivity.self, forKey: .conversationActivity) else { return signal }
        return ConversationSignal(activity: activity, messageForOwner: signal.messageForOwner)
    }
}
struct PageFacts: Codable, Sendable {
    let matchCount: Int
    let returnCount: Int
    let limit: Int
    let offset: Int
    let complete: Bool
    let nextOffset: Int?
}
struct TicketsResponse: Codable, Sendable { let tickets: [TicketSummary]; let page: PageFacts }
struct ManagersResponse: Codable, Sendable { let managers: [ManagerSummary]; let page: PageFacts }
struct TicketSummary: Codable, Identifiable, Sendable {
    var integrityError: TicketIntegrityIssue? = nil
    var locale: String? = nil
    var machineId: String? = nil
    let id: String
    let title: String
    let workerType: String?
    var stage: String
    let ticketStatus: String
    /// Where the server placed the Ticket.
    var group: String?
    let isBacklogged: Bool
    let blocked: Bool?
    let recapPreview: String
    let activityAt: Double?
    let projectId: String?
    let project: String?
    let manager: Principal?
    let managerId: String?
    let managerTitle: String?
    let awaitingReply: Bool
    let awaitingAnswer: Bool
    var awaitingApproval: Bool
    var awaitingAgentApproval: Bool
    let assigned: Bool
    var agentState: String
    var conversationSignal: ConversationSignal?
    enum CodingKeys: String, CodingKey { case integrityError, locale, machineId, id, title, workerType, stage, ticketStatus, group, isBacklogged, blocked, recapPreview, activityAt, projectId, project, manager, managerId, managerTitle, awaitingReply, awaitingAnswer, awaitingApproval, awaitingAgentApproval, assigned, agentState, conversationSignal }
}
/// A detail read's worker row whose working and unread marks the navigation view keeps current.
protocol LiveMarkedWorker {
    var stage: String { get set }
    var awaitingApproval: Bool { get set }
    var awaitingAgentApproval: Bool { get set }
    var id: String { get }
    var group: String? { get set }
    var agentState: String { get set }
    var conversationSignal: ConversationSignal? { get set }
}
extension TicketSummary: LiveMarkedWorker {}
struct ManagerSummary: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let projectId: String
    let project: String
    let settled: Bool?
    let createdAt: Double
    let updatedAt: Double
    let awaitingReply: Bool
    let awaitingAnswer: Bool
    let awaitingApproval: Bool
    let awaitingAgentApproval: Bool
    let conversationSignal: ConversationSignal?
}

// Read projection of /api/executor/health and the web's ticketMachines rules.
struct ExecutorHealth: Codable, Sendable {
    struct Identity: Codable, Sendable {
        let executorIncarnation: String
        let connectionGeneration: Int
    }
    let mode: String
    let identity: Identity?
    let connectionState: String
    let lastContactAtMs: Double?
    var activityKnown: Bool {
        mode == "remote" && connectionState == "ready" && (identity?.connectionGeneration ?? 0) > 0
    }
    var contactSentence: String {
        guard let lastContactAtMs else { return "Last contact: unknown." }
        return "Last contact: \(Date(timeIntervalSince1970: lastContactAtMs / 1000).formatted(date: .abbreviated, time: .standard)) · \(TimeZone.current.identifier)."
    }
}
struct MachineCatalog: Decodable, Sendable {
    struct Machine: Decodable, Sendable {
        let machineId: String
        let name: String
        var icon: String? = nil
        /// Whether the machine is connected now. An older server does not say.
        var available: Bool? = nil
    }
    let machines: [Machine]
}

enum TicketMachine {
    /// A Ticket on an external machine. An older home still sends `macos` for it.
    static func isExternal(_ locale: String?) -> Bool { locale == "external" || locale == "macos" }
    static func name(_ locale: String?, machineId: String? = nil, machines: [MachineCatalog.Machine] = []) -> String {
        if let machineId, let machine = machines.first(where: { $0.machineId == machineId }) { return machine.name }
        switch locale { case "external", "macos": return "Remote machine"; case "vps": return "Home"; default: return "Machine" }
    }
    /** The SF Symbol for the machine's own icon. A machine not yet read shows the neutral server. */
    static func symbol(machineId: String?, machines: [MachineCatalog.Machine] = []) -> String {
        switch machines.first(where: { $0.machineId == machineId })?.icon {
        case "laptop": "laptopcomputer"
        case "desktop": "desktopcomputer"
        case "cloud": "cloud"
        default: "server.rack"
        }
    }
    static func activityUnknown(_ locale: String?, health: ExecutorHealth?) -> Bool {
        switch locale {
        case "vps": false
        case "external", "macos": health?.activityKnown != true
        default: true
        }
    }
    static func conversationActivityUnknown(_ locale: String?, owner: ConversationOwner, health: ExecutorHealth?) -> Bool {
        guard case .ticket = owner else { return false }
        return activityUnknown(locale, health: health)
    }
    enum DockActivity: Equatable { case known, unknown, notReadYet }
    /// What the conversation dock may say about activity. "Unknown" is only for a failed
    /// read, a machine out of contact, or a status still missing when the wait has ended.
    /// A status or machine the phone has not read yet leaves the line blank.
    static func dockActivity(owner: ConversationOwner, statusCurrent: Bool, readFailed: Bool,
                             locale: String?, health: ExecutorHealth?, waitEnded: Bool) -> DockActivity {
        if readFailed { return .unknown }
        var waiting = !statusCurrent
        if case .ticket = owner {
            if locale == nil || (isExternal(locale) && health == nil) { waiting = true }
            else if activityUnknown(locale, health: health) { return .unknown }
        }
        if waiting { return waitEnded ? .unknown : .notReadYet }
        return .known
    }
    static func unknownActivityText(_ locale: String?, machineId: String? = nil, machines: [MachineCatalog.Machine] = []) -> String {
        if let machineId, let machine = machines.first(where: { $0.machineId == machineId }) {
            return "Current activity on \(machine.name) is unknown."
        }
        return isExternal(locale) ? "Current activity on the remote machine is unknown." : "Current activity is unknown."
    }
    static func accessibilityLabel(_ title: String, locale: String?, machineId: String? = nil, machines: [MachineCatalog.Machine] = [], health: ExecutorHealth?) -> String {
        let machine = ", runs on " + name(locale, machineId: machineId, machines: machines)
        let unknown = unknownActivityText(locale, machineId: machineId, machines: machines)
        let activity = String(unknown.dropLast()).replacingOccurrences(of: "Current activity", with: "current activity")
        return title + machine + (activityUnknown(locale, health: health) ? ", " + activity : "")
    }
    static func signal(_ signal: ConversationSignal?, locale: String?, health: ExecutorHealth?, completed: Bool = false) -> ConversationSignal? {
        // A completed Ticket, or a machine whose activity is unknown, never shows as busy.
        signal.map { signal in
            let masked = signal.working && (completed || activityUnknown(locale, health: health))
            return ConversationSignal(activity: masked ? .idle : signal.activity, messageForOwner: signal.messageForOwner)
        }
    }
}
extension TicketSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let issue = try c.decodeIfPresent(TicketIntegrityIssue.self, forKey: .integrityError)
        func required<T: Decodable>(_ type: T.Type, _ key: CodingKeys, broken: T) throws -> T {
            if issue != nil { return try c.decodeIfPresent(type, forKey: key) ?? broken }
            return try c.decode(type, forKey: key)
        }
        integrityError = issue
        locale = try c.decodeIfPresent(String.self, forKey: .locale)
        machineId = try c.decodeIfPresent(String.self, forKey: .machineId)
        id = try required(String.self, .id, broken: "")
        title = try required(String.self, .title, broken: "")
        workerType = try c.decodeIfPresent(String.self, forKey: .workerType)
        stage = try required(String.self, .stage, broken: "")
        ticketStatus = try required(String.self, .ticketStatus, broken: "")
        group = try c.decodeIfPresent(String.self, forKey: .group)
        isBacklogged = try required(Bool.self, .isBacklogged, broken: false)
        blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked)
        recapPreview = try required(String.self, .recapPreview, broken: issue?.reason ?? "")
        activityAt = try c.decodeIfPresent(Double.self, forKey: .activityAt)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId)
        project = try c.decodeIfPresent(String.self, forKey: .project)
        manager = try c.decodeIfPresent(Principal.self, forKey: .manager)
        managerId = try c.decodeIfPresent(String.self, forKey: .managerId)
        managerTitle = try c.decodeIfPresent(String.self, forKey: .managerTitle)
        awaitingReply = try required(Bool.self, .awaitingReply, broken: false)
        awaitingAnswer = try required(Bool.self, .awaitingAnswer, broken: false)
        awaitingApproval = try required(Bool.self, .awaitingApproval, broken: false)
        awaitingAgentApproval = try required(Bool.self, .awaitingAgentApproval, broken: false)
        assigned = try required(Bool.self, .assigned, broken: false)
        agentState = try required(String.self, .agentState, broken: "errored")
        conversationSignal = try ConversationSignal.row(from: decoder)
    }
}
