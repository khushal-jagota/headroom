import Foundation

/// One saved phone action. The outbox saves it before the screen moves on, and sends it
/// while the app is open. `waiting` looks done on screen; only `failed` (refused, or
/// given up after the server kept answering without settling it) shows a mark.
struct PendingWork: Codable, Identifiable, Sendable {
    enum Kind: String, Codable { case message, approval, sendBack, voice, markRead, askAnswer }
    enum State: String, Codable { case recording, waiting, sent, failed }
    let id: String
    let created: Date
    let kind: Kind
    var state: State = .waiting
    /// Why it failed, shown on the item. Empty until it fails.
    var note: String = ""
    var owner: ConversationOwner?
    var message: ConversationSend?
    var ticketID: String?
    var proposal: TicketProposal?
    var approval: ReviewApproval?
    var guidance: String?
    /// A video decision keeps its captured local intent until upload references can freeze.
    var decisionIntent: DecisionCommand?
    var decisionConversationID: String?
    /// Mutable upload facts are overlaid from OutgoingMetadata, never written into this payload.
    var videoDelivery: VideoDeliveryState?
    var protectedDecisionBody: Data?
    /// Build 21 can create revision commands before Update. Older saved commands still require a new review.
    var usesProposalRevision: Bool?
    var protectedProposalCreatedAt: Double?
    var audioFile: String?
    var draftID: String?
    var decisionDraftUpdatedAt: Date?
    /// Present for new approvals, even when no saved attachment version matches.
    /// Older saved decisions use their existing content comparison.
    struct DecisionAttachmentVersion: Codable, Sendable { let updatedAt: Date? }
    var decisionAttachmentVersion: DecisionAttachmentVersion?
    /// A decision's pictures and files until the decision is frozen; then they live in its body.
    var decisionAttachments: [ConversationSend.Piece]?
    var completed: Date?
    var priorMessageIDs: [String]?
    /// The persisted key predates recovery for messages without photos.
    var rejectedPhotoDraft: RejectedMessageDraft?
    var ticketTitle: String?
    var proposalFieldLabel: String?
    /// Mark read: the conversation and the read point to move it to.
    var readConversationID: String?
    var readThroughSequence: Int?
    var askAnswer: AskAnswer?
    var answerDraftUpdatedAt: Date?
    /// The Review queue can carry this ask's time without its question body.
    var reviewAskWaitingSince: Double?
    var displayText: String {
        message?.content.compactMap { $0.text ?? $0.fileName }.joined(separator: "\n") ?? (kind == .approval ? "Approve" : kind == .sendBack ? "Send back" : "Voice recording")
    }
}

/// An answer to an agent's ask. The question and the chosen labels are saved with it,
/// because the ask can be gone by the time the answer is sent.
struct AskAnswer: Codable, Sendable, Equatable {
    struct Question: Codable, Sendable, Equatable {
        let id: String
        let prompt: String
        /// The values the server receives.
        let answers: [String]
        /// What the person chose, as they read it.
        let labels: [String]
        var attachments: [ConversationSend.Piece]?
        var draftID: String?
        var textVersion: Date?
        var attachmentVersion: Date?
    }
    enum Request: Codable, Sendable, Equatable {
        case permission(askID: String, optionID: String)
        case userInput(requestID: String)

        var id: String {
            switch self {
            case .permission(let id, _), .userInput(let id): id
            }
        }
    }
    let conversationID: String
    let request: Request
    var questions: [Question]
    var hasAttachments: Bool { questions.contains { $0.attachments?.isEmpty == false } }

    /// The ordinary message that carries an answer the ask no longer waits for.
    var lateMessageText: String {
        questions.map { "Answer to \"\($0.prompt)\": \($0.labels.joined(separator: ", "))" }.joined(separator: "\n")
    }
}

/// Only empty post-clear versions are stored. Attachments stay in the message.
struct RejectedMessageDraft: Codable, Sendable {
    let id: String
    let originalText: String?
    let clearedTextUpdatedAt: Date?
    let clearedAttachmentsUpdatedAt: Date?
}

/// Upload checkpoints and final wire references for one immutable outgoing action.
struct VideoDeliveryState: Codable, Sendable {
    var uploads: [String: String] = [:]
    var frozenContent: [ConversationSend.Piece]?
    var frozenDecisionBody: Data?
}
