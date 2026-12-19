import Foundation

/// The facts already supplied by the two existing worker endpoints.
protocol GroupedWorker: Identifiable where ID == String {
    var integrityError: TicketIntegrityIssue? { get }
    var locale: String? { get }
    var machineId: String? { get }
    var title: String { get }
    var recapPreview: String { get }
    var stage: String { get }
    /// Where the server placed the Ticket.
    var group: String? { get }
    var awaitingApproval: Bool { get }
    var awaitingAgentApproval: Bool { get }
    var awaitingAnswer: Bool { get }
    var assigned: Bool { get }
    var agentState: String { get }
    var activityAt: Double? { get }
    var conversationSignal: ConversationSignal? { get }
}
extension ManagerTicket: GroupedWorker {}
extension TicketSummary: GroupedWorker {}

enum WorkerGroup: String, CaseIterable, Identifiable {
    case approval, answer, yours, errored, agent, agentApproval, empty, blocked, backlogged, done
    var id: String { rawValue }
    var title: String {
        switch self {
        case .approval: "Needs Your Approval"
        case .answer: "Needs Your Answer"
        case .yours: "Paired"
        case .errored: "Errored"
        case .agent: "Agent owned"
        case .agentApproval: "Awaiting an Agent’s Approval"
        case .empty: "Empty"
        case .blocked: "Blocked"
        case .backlogged: "Backlogged"
        case .done: "Done"
        }
    }
    // Only the groups that wait on the owner start open; the reader's choice then holds for the visit.
    var initiallyExpanded: Bool { self == .approval || self == .answer || self == .yours }

    /// The server places every Ticket in one group. This names it on the iPhone.
    static func classify(_ ticket: some GroupedWorker) -> Self {
        switch ticket.group {
        case "awaiting_approval": .approval
        case "awaiting_answer": .answer
        case "assigned": .yours
        case "errored": .errored
        case "agent": .agent
        case "status_awaiting_approval": .agentApproval
        case "blocked": .blocked
        case "backlog": .backlogged
        case "done": .done
        default: .empty
        }
    }

    static func ordered<T: GroupedWorker>(_ rows: [T]) -> [T] {
        rows.sorted {
            if ($0.activityAt ?? 0) != ($1.activityAt ?? 0) { return ($0.activityAt ?? 0) > ($1.activityAt ?? 0) }
            let order = $0.title.localizedCaseInsensitiveCompare($1.title)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }
}

/// Matches web/src/lib/railMark.ts. A hidden spinner still takes priority over agent approval.
enum TicketRowMark: String {
    case message = "Unread message"
    case review = "Needs your approval"
    case answer = "Needs your answer"
    case paired = "Paired"
    case errored = "Errored"
    case agentReview = "Awaiting an agent's approval"
    case working = "Working"
    case settingUp = "Setting up"

    static func visible(for ticket: some GroupedWorker, health: ExecutorHealth?) -> Self? {
        if ticket.conversationSignal?.messageForOwner == true { return .message }
        if ticket.awaitingApproval { return .review }
        switch ticket.group {
        case "awaiting_answer": return .answer
        case "assigned": return .paired
        case "errored": return .errored
        default: break
        }
        let working = ticket.stage != "done" && ticket.conversationSignal?.working == true
        if ticket.awaitingAgentApproval && !working { return .agentReview }
        guard ticket.stage != "done", !TicketMachine.activityUnknown(ticket.locale, health: health) else { return nil }
        if working { return .working }
        return ticket.agentState == "setting_up" ? .settingUp : nil
    }
}
