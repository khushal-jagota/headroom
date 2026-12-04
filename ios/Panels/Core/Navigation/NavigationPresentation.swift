import Foundation

/// Conversation facts from one current view, as web/src/lib/navigation/knowledge.ts
/// accepts them. `nil` is unknown: it never becomes an idle or read fact.
struct ConversationKnowledge: Equatable, Sendable {
    let activity: ConversationActivity?
    let awaitingAnswer: Bool?
    let messageForOwner: Bool?

    init(_ value: ViewConversationValue) {
        activity = value.attention.current?.activity
        awaitingAnswer = value.attention.current?.awaitingAnswer
        messageForOwner = value.attention.durable.messageForOwner
    }
}

/// A partial conversation signal: only known facts are present.
struct NavigationSignal: Equatable, Sendable {
    var activity: ConversationActivity?
    var messageForOwner: Bool?
    init(_ knowledge: ConversationKnowledge?) { activity = knowledge?.activity; messageForOwner = knowledge?.messageForOwner }
}

struct NavigationTicket: Sendable {
    let machineId: String
    let locale: String?
    let id: String
    let title: String
    let workerType: String?
    let stage: String
    let ticketStatus: String
    /// Where the server placed the Ticket.
    let group: String?
    let isBacklogged: Bool
    let blocked: Bool
    let terminal: Bool
    let createdAt: Double
    let activityAt: Double
    let conversationId: String?
    let signal: NavigationSignal
    let awaitingReply: Bool?
    let awaitingAnswer: Bool?
    let awaitingApproval: Bool
    let awaitingAgentApproval: Bool
    let assigned: Bool
    let agentState: String?
    let gatingField: String?
    let recap: String
    let recapPreview: String
    let manager: Principal
    let managerId: String?
    let managerTitle: String?
    let projectId: String?
    let project: String?
}

struct NavigationManager: Sendable {
    let id: String
    let title: String
    let createdAt: Double
    let updatedAt: Double
    let settled: Bool
    let projectId: String
    let project: String?
    let recap: String
    let recapPreview: String
    let conversationId: String?
    let signal: NavigationSignal
    let awaitingReply: Bool?
    let awaitingAnswer: Bool?
}

struct NavigationChief: Sendable {
    let label: String
    let conversationId: String?
    let signal: NavigationSignal
}

/// Port of web/src/lib/navigation/presentation.ts navigationWorkspacePresentation for
/// the facts the phone shows. One coherent view in, derived rows out; no reads.
struct NavigationPresentation: Sendable {
    let tickets: [NavigationTicket]
    let ticketsById: [String: NavigationTicket]
    let managers: [NavigationManager]
    let managersById: [String: NavigationManager]
    let chief: NavigationChief?

    init(_ records: [ViewRecord]) {
        var knowledge: [String: ConversationKnowledge] = [:]
        var rawTickets: [(String, ViewTicketValue)] = []
        var rawTicketsById: [String: ViewTicketValue] = [:]
        var rawManagers: [(String, ViewManagerValue)] = []
        var rawManagersById: [String: ViewManagerValue] = [:]
        var projects: [String: String] = [:]
        var chiefRecord: ViewChiefValue?

        for record in records {
            switch record {
            case .conversation(let id, let value): knowledge[id] = ConversationKnowledge(value)
            case .ticket(let id, let row):
                if rawTicketsById[id] == nil { rawTickets.append((id, row)) } else if let index = rawTickets.firstIndex(where: { $0.0 == id }) { rawTickets[index] = (id, row) }
                rawTicketsById[id] = row
            case .manager(let id, let value):
                if rawManagersById[id] == nil { rawManagers.append((id, value)) } else if let index = rawManagers.firstIndex(where: { $0.0 == id }) { rawManagers[index] = (id, value) }
                rawManagersById[id] = value
            case .project(let id, let value): projects[id] = value.name
            case .chief(let value): chiefRecord = value
            case .address, .other: break
            }
        }
        func known(_ conversation: String?) -> ConversationKnowledge? { conversation.flatMap { knowledge[$0] } }

        let tickets: [NavigationTicket] = rawTickets.map { id, row in
            let facts = known(row.conversationId)
            let parent = row.managerKind == "chief" ? nil : row.managerId
            let manager = parent.map { Principal(kind: "manager", id: $0) } ?? Principal(kind: "chief", id: "chief")
            let parentRow = parent.flatMap { rawManagersById[$0] }
            // A Ticket's Project is its parent's when it has one, as the web masthead joins it.
            let projectId = parent == nil ? row.projectId : parentRow?.projectId
            let project = projectId.flatMap { projects[$0] }
            if row.integrityError != nil {
                return NavigationTicket(machineId: row.machineId, locale: row.locale, id: id, title: row.title, workerType: row.workerType, stage: row.stage, ticketStatus: "errored",
                    group: row.group, isBacklogged: row.isBacklogged, blocked: false, terminal: false, createdAt: row.createdAt, activityAt: row.updatedAt,
                    conversationId: row.conversationId, signal: NavigationSignal(facts), awaitingReply: facts?.messageForOwner,
                    awaitingAnswer: facts?.awaitingAnswer, awaitingApproval: row.awaitingApproval ?? false, awaitingAgentApproval: row.awaitingAgentApproval ?? false,
                    assigned: row.assigned ?? false, agentState: row.agentState, gatingField: nil, recap: row.recap, recapPreview: row.recapPreview,
                    manager: manager, managerId: parent, managerTitle: parentRow?.title, projectId: row.projectId, project: project)
            }
            return NavigationTicket(machineId: row.machineId, locale: row.locale, id: id, title: row.title, workerType: row.workerType, stage: row.stage, ticketStatus: row.ticketStatus,
                group: row.group, isBacklogged: row.isBacklogged, blocked: row.blocked ?? false, terminal: row.terminal ?? false, createdAt: row.createdAt,
                activityAt: row.updatedAt, conversationId: row.conversationId, signal: NavigationSignal(facts),
                awaitingReply: facts?.messageForOwner, awaitingAnswer: facts?.awaitingAnswer,
                awaitingApproval: row.awaitingApproval ?? false, awaitingAgentApproval: row.awaitingAgentApproval ?? false, assigned: row.assigned ?? false,
                agentState: row.agentState,
                gatingField: row.gatingField,
                recap: row.recap, recapPreview: row.recapPreview, manager: manager, managerId: parent, managerTitle: parentRow?.title,
                projectId: row.projectId, project: project)
        }
        let managers: [NavigationManager] = rawManagers.compactMap { id, row in
            guard !row.isLean, let projectId = row.projectId else { return nil }
            let facts = known(row.conversationId)
            return NavigationManager(id: id, title: row.title, createdAt: row.createdAt, updatedAt: row.updatedAt, settled: row.settled,
                projectId: projectId, project: projects[projectId], recap: row.recap ?? "", recapPreview: row.recapPreview ?? "",
                conversationId: row.conversationId, signal: NavigationSignal(facts), awaitingReply: facts?.messageForOwner,
                awaitingAnswer: facts?.awaitingAnswer)
        }
        let chief = chiefRecord.map { NavigationChief(label: $0.label, conversationId: $0.conversationId, signal: NavigationSignal(known($0.conversationId))) }

        self.tickets = tickets
        ticketsById = Dictionary(tickets.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        self.managers = managers
        managersById = Dictionary(managers.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        self.chief = chief
    }
}
