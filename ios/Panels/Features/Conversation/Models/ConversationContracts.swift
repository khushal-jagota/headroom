import Foundation

// Subset of conversation/views/contracts.py, shared with the web projection.
enum ConversationLens: String, CaseIterable, Sendable { case focus, team, full }
struct ConversationSnapshot: Codable, Sendable {
    let page: ConversationPage
    let status: ConversationStatus
    /// The tail's cursor: a following changes frame continues from this sequence.
    var coverage: ConversationCoverage? = nil
    /// The stops this home serves. A home older than Team sends none: it serves Focus and Full.
    var supportedLenses: [String]? = nil
}
struct ConversationCoverage: Codable, Equatable, Sendable { let throughSequence: Int }
struct ConversationPage: Codable, Sendable {
    let items: [ConversationItem]
    let older: ConversationCursor?
    var projectionVersion: Int? = nil
    var scope: ConversationCursor.Scope? = nil
    var newer: ConversationCursor? = nil
    enum CodingKeys: String, CodingKey { case items, older, projectionVersion, scope, newer }
}
extension ConversationPage {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        items = try ConversationItem.lossyList(values, forKey: .items)
        older = try values.decodeIfPresent(ConversationCursor.self, forKey: .older)
        projectionVersion = try values.decodeIfPresent(Int.self, forKey: .projectionVersion)
        scope = try values.decodeIfPresent(ConversationCursor.Scope.self, forKey: .scope)
        newer = try values.decodeIfPresent(ConversationCursor.self, forKey: .newer)
    }
}
struct ConversationCursor: Codable, Sendable {
    let projectionVersion: Int
    let lens: String
    let scope: Scope
    let order: Order
    struct Scope: Codable, Hashable, Sendable {
        let kind: String
        let key: String?
        private enum CodingKeys: String, CodingKey { case kind, key }
        func encode(to encoder: any Encoder) throws {
            var values = encoder.container(keyedBy: CodingKeys.self)
            try values.encode(kind, forKey: .kind)
            if let key { try values.encode(key, forKey: .key) }
            else { try values.encodeNil(forKey: .key) }
        }
    }
    struct Order: Codable, Equatable, Sendable { let sequence: Int; let slot: Int }
}
struct ConversationItem: Equatable, Codable, Identifiable, Sendable {
    let kind: String
    let key: String
    let senderMessageId: String?
    let turnKey: String?
    let sourceSequence: Int?
    let body: ConversationDeliveredBody?
    var order: ConversationCursor.Order? = nil
    var rowKind: String? = nil
    var workGroupKey: String? = nil
    var foldRule: String? = nil
    var settled: Bool? = nil
    var stopped: Bool? = nil
    var startedAtUnixMilliseconds: Int64? = nil
    var ending: String? = nil
    var durationSeconds: Double? = nil
    var toolCallCount: Int? = nil
    var foldedMessageCount: Int? = nil
    var latestMessageKey: String? = nil
    var isLatest: Bool? = nil
    var entryCount: Int? = nil
    var latestEntryKey: String? = nil
    /// A closed run's calls counted by kind, so its line can say what it did before its
    /// calls are read (server/conversation/views/contracts.ts `call_summary`).
    var callSummary: CallSummary? = nil
    struct CallSummary: Equatable, Codable, Sendable {
        struct Kind: Equatable, Codable, Sendable { let kind: String; let count: Int }
        let kinds: [Kind]
        let failedCount: Int
    }
    var id: String { senderMessageId ?? key }
    var historyScope: ConversationCursor.Scope? {
        guard kind == "turn" || kind == "work_group" else { return nil }
        return .init(kind: kind, key: key)
    }
}
extension ConversationItem {
    /// The items of one page or frame. An item that this build cannot read takes its place
    /// as a row that says so, so one new row shape never costs the whole update.
    private struct Header: Decodable {
        let key: String
        let turnKey: String?
        let sourceSequence: Int?
        let order: ConversationCursor.Order?
    }
    private struct Skip: Decodable { init(from decoder: Decoder) throws {} }
    static func lossyList<Key: CodingKey>(_ values: KeyedDecodingContainer<Key>, forKey key: Key) throws -> [ConversationItem] {
        var list = try values.nestedUnkeyedContainer(forKey: key)
        var items: [ConversationItem] = []
        while !list.isAtEnd {
            // A failed decode leaves the list at the same element.
            if let item = try? list.decode(ConversationItem.self) { items.append(item); continue }
            guard let header = try? list.decode(Header.self) else { _ = try list.decode(Skip.self); continue }
            let body = ConversationBody(kind: "unsupported", content: nil, title: unsupportedText, detail: nil, state: nil,
                ending: nil, errorSummary: nil, refusalDetail: nil, reason: nil, questions: nil)
            items.append(ConversationItem(kind: "row", key: header.key, senderMessageId: nil, turnKey: header.turnKey,
                sourceSequence: header.sourceSequence, body: .init(kind: "inline", value: body, reference: nil),
                order: header.order, rowKind: "unsupported"))
        }
        return items
    }
    static let unsupportedText = "This item needs a newer version of the app."
}
struct ConversationDeliveredBody: Equatable, Codable, Sendable {
    let kind: String
    let value: ConversationBody?
    let reference: ConversationBodyReference?
}
struct ConversationBodyReference: Equatable, Codable, Sendable {
    let bodyId: String
    let version: String
    let byteCount: Int
    let mediaType: String
}
struct ConversationBodyChunk: Decodable, Sendable {
    let text: String
    let nextOffset: Int?
}
struct ConversationBody: Equatable, Codable, Sendable {
    let kind: String
    let content: [Piece]?
    let title: String?
    let detail: String?
    let state: String?
    let ending: String?
    let errorSummary: String?
    let refusalDetail: String?
    let reason: String?
    let questions: [Question]?
    var senderLabel: String? = nil
    /// Who sent a prompt (null for Panels' own) and who a sent agent message went to.
    var sender: Principal? = nil
    var recipient: Principal? = nil
    /// A prompt that opens or resumes a Ticket's Worker step: its decisions, then the brief.
    var workerStep: WorkerStep? = nil
    var answerFate: String? = nil
    var toOwner: Bool? = nil
    var deliveryFailure: String? = nil
    var toolName: String? = nil
    var launchesSubagent: Bool? = nil
    var taskId: String? = nil
    var taskDescription: String? = nil
    var taskStatus: String? = nil
    var model: String? = nil
    var reasoningEffort: String? = nil
    var replyText: String? = nil
    var noticeText: String? = nil
    var ticketId: String? = nil
    /// A proposal this agent filed or decided: the Ticket's title, the field, approve or send_back.
    var ticketTitle: String? = nil
    var fieldLabel: String? = nil
    var decision: String? = nil
    var status: String? = nil
    var toolCallId: String? = nil
    var toolKind: String? = nil
    var startedDetail: String? = nil
    var cappedDetailSequence: Int? = nil
    var automaticCompactionResult: String? = nil
    var askId: String? = nil
    var answeredOptionLabel: String? = nil
    /// Dangerous mode gave the answer. No person chose it.
    var answeredByDangerousMode: Bool? = nil
    var answers: [Answer]? = nil
    var failureDetail: String? = nil
    var deadReason: String? = nil
    var name: String? = nil
    var provider: String? = nil
    var use: String? = nil
    var help: String? = nil
    var helpUrl: String? = nil
    var requestId: String? = nil
    var delivery: RequestDelivery? = nil
    // A credential request's public metadata (CredentialRequestRowBody). It never holds a secret.
    var authKind: String? = nil
    var headerName: String? = nil
    var fields: [RequestField]? = nil
    var replacement: RequestReplacement? = nil
    var credential: RequestCredential? = nil
    struct Answer: Equatable, Codable, Sendable { let questionId: String; let answers: [String] }
    struct WorkerStep: Equatable, Codable, Sendable {
        let decisions: [StepDecision]
        /// The opener's words after its decisions. Full shows them folded.
        let brief: String
        /// Pictures and files that belong to no shown decision, such as an old opener's.
        let briefAttachments: [Piece]
    }
    /// A decision on a Ticket proposal: "Sent back Wireframe", by whom, and the note.
    struct StepDecision: Equatable, Codable, Sendable {
        let decision: String
        let fieldLabel: String
        let decidedBy: Principal
        let decidedByLabel: String
        let note: String?
        let attachments: [Piece]
        /// Focus shows the owner's decisions that carry a note.
        let inFocus: Bool
    }
    /// The owner, the Chief, a Manager, a Ticket, or Panels itself ("system").
    struct Principal: Equatable, Codable, Sendable { let kind: String; let id: String }
    struct RequestDelivery: Equatable, Codable, Sendable { var attemptId: String? = nil; let status: String; let refusalReason: String? }
    struct RequestField: Equatable, Codable, Sendable { let name: String; let file: Bool }
    struct RequestReplacement: Equatable, Codable, Sendable { let credentialId: String; let name: String; let revision: Int }
    struct RequestCredential: Equatable, Codable, Sendable {
        let id: String
        let reference: Reference
        let revision: Int
        struct Reference: Equatable, Codable, Sendable { let name: String }
    }
    var answerSentence: String? { answerSentence(machineName: nil) }
    func answerSentence(machineName: String?) -> String? {
        switch answerFate {
        case "saved": "The home saved your answer. Delivery to \(machineName ?? "the worker machine") is pending."
        case "applied": "\(machineName ?? "The worker machine") applied your answer."
        case "unconfirmed": "The home saved your answer. The original request is gone, so the app cannot confirm delivery."
        default: nil
        }
    }
    struct Piece: Equatable, Codable, Sendable {
        let piece: String
        let text: String?
        let fileName: String?
        var storedFileId: String? = nil
        var mediaType: String? = nil
        var byteCount: Int? = nil
        var width: Int? = nil
        var height: Int? = nil
        var isImage: Bool { piece == "image" || mediaType?.hasPrefix("image/") == true }
        var isVideo: Bool { mediaType?.hasPrefix("video/") == true }
        static let mediaBoxMaximumHeight = 240.0
        /// A very wide picture still gets a box that can be seen and tapped.
        static let mediaBoxMinimumHeight = 48.0
        /// The height of a picture's or video's box at the row's width, fixed before the
        /// picture loads: its known shape between the two limits, or the upper limit with no
        /// known size.
        func mediaBoxHeight(width boxWidth: Double) -> Double {
            guard let width, let height, width > 0, height > 0 else { return Self.mediaBoxMaximumHeight }
            let shaped = boxWidth * Double(height) / Double(width)
            return min(Self.mediaBoxMaximumHeight, max(Self.mediaBoxMinimumHeight, shaped))
        }
    }
    struct Question: Equatable, Codable, Sendable { let question: String }
    var text: String {
        if let content { return content.compactMap(\.text).joined(separator: "\n") }
        switch kind {
        case "agent_turn_started": return reason ?? ""
        case "safety_check_refused":
            return ["Safety check blocked", toolName, reason].compactMap { $0 }.joined(separator: " · ")
        case "background_task_started", "background_task_ended":
            let label = launchesSubagent == true ? "Subagent" : "Background task"
            let state = taskStatus ?? (kind == "background_task_started" ? "started" : "ended")
            return "\(label) \(state) · " + (taskDescription ?? "Task")
        case "model_changed": return [model, reasoningEffort].compactMap { $0 }.joined(separator: " ")
        case "context_compacted": return "Context compacted"
        case "command_reply": return replyText ?? ""
        case "system_notice": return noticeText ?? ""
        case "ticket_created": return title ?? ""
        case "proposal_filed": return "Proposed " + (fieldLabel ?? "")
        case "proposal_decided": return (decision == "approve" ? "Approved " : "Sent back ") + (fieldLabel ?? "")
        case "turn_stopped": return "Stopped without a recorded ending"
        case "turn_ended":
            if ending == "failed" { return errorSummary ?? "The turn failed." }
            if ending == "interrupted" { return "Stopped" }
            return automaticCompactionResult == "not_compacted" ? "Automatic compaction did not complete." : ""
        case "credential_request": return [name, provider, use, help].compactMap { $0 }.joined(separator: "\n")
        default: break
        }
        return title ?? questions?.map(\.question).joined(separator: "\n") ?? errorSummary ?? detail ?? (kind == "deferred" ? "Long message — open on the web to read in full" : "")
    }
    var isPrompt: Bool { kind.hasPrefix("prompt") }
    /// The person's own message: the record names the owner as its sender, or, for a message
    /// recorded before prompts carried their sender, its label is the owner's.
    var isOwnerPrompt: Bool {
        guard isPrompt else { return false }
        if let sender { return sender.kind == "owner" }
        return senderLabel == nil || ["You", "owner"].contains(senderLabel!)
    }
    /// A message Panels wrote itself, not an agent or a person.
    var isFromPanels: Bool {
        guard isPrompt, !isOwnerPrompt else { return false }
        if let sender { return sender.kind == "system" }
        return (senderLabel ?? "").trimmingCharacters(in: .whitespaces).range(of: #"^Panels\b"#, options: .regularExpression) != nil
    }
}
struct ConversationStatus: Equatable, Codable, Sendable {
    let authority: String
    let turnRunning: Bool?
    let liveOutput: ConversationLiveOutput?
    let rest: Rest
    /// A change of either needs a fresh tail snapshot, as on the web.
    var stoppedWithoutEnding: Bool? = nil
    var runtimeEpoch: String? = nil
    var pendingPermission: RequestIdentity? = nil
    var pendingUserInput: RequestIdentity? = nil
    var backgroundTasks: [BackgroundTask]? = nil
    var diagnosticsExpired: Bool? = nil
    var liveToolKey: String? = nil
    var liveToolProgress: ConversationBodyReference? = nil
    /// What the agent is doing now, as the server decides it. Nil while home has no
    /// current authority for the conversation.
    var activity: ConversationActivity? = nil

    enum CodingKeys: String, CodingKey {
        case authority, turnRunning, liveOutput, rest, stoppedWithoutEnding, runtimeEpoch, pendingPermission
        case pendingUserInput, backgroundTasks, diagnosticsExpired, liveToolKey, liveToolProgress, activity
    }

    var requests: [RequestIdentity] {
        guard authority == "current", turnRunning == true else { return [] }
        return [pendingPermission, pendingUserInput].compactMap { $0 }
    }

    struct RequestIdentity: Equatable, Codable, Sendable {
        let kind: String
        let requestId: String
        let rowKey: String
        let sourceSequence: Int
    }
    struct BackgroundTask: Equatable, Codable, Sendable {
        let taskId: String
        let taskDescription: String
    }
    struct LatestTurn: Equatable, Codable, Sendable {
        let startedAtUnixMilliseconds: Int64?
    }
    struct BackgroundWork: Equatable, Codable, Sendable {
        let key: String
        let startedAtUnixMilliseconds: Int64
        let durationSeconds: Double?
        let hiddenInFocus: Bool
    }
    struct Rest: Equatable, Codable, Sendable {
        let latestHappened: Happened?
        let latestOwnerMessageSequence: Int?
        let latestTool: Happened?
        let permissionTitleExcerpt: String?
        let planProgress: Plan
        var latestOwnerMessagePreview: String? = nil
        var latestTurn: LatestTurn? = nil
        var backgroundWork: BackgroundWork? = nil
    }
    struct Happened: Equatable, Codable, Sendable {
        let kind: String
        let excerpt: String?
        let title: String?
        var senderLabel: String? = nil
    }
    struct Plan: Equatable, Codable, Sendable { let currentTextExcerpt: String? }
    var line: String {
        if authority != "current" { return "Connection status unavailable" }
        if let title = rest.permissionTitleExcerpt { return title }
        if activity == .working { return rest.planProgress.currentTextExcerpt ?? rest.latestTool?.title ?? "Working…" }
        return rest.latestHappened?.excerpt ?? "Conversation"
    }
}
extension ConversationStatus {
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        authority = try c.decode(String.self, forKey: .authority)
        turnRunning = try c.decodeIfPresent(Bool.self, forKey: .turnRunning)
        liveOutput = try c.decodeIfPresent(ConversationLiveOutput.self, forKey: .liveOutput)
        rest = try c.decode(Rest.self, forKey: .rest)
        stoppedWithoutEnding = try c.decodeIfPresent(Bool.self, forKey: .stoppedWithoutEnding)
        runtimeEpoch = try c.decodeIfPresent(String.self, forKey: .runtimeEpoch)
        pendingPermission = try c.decodeIfPresent(RequestIdentity.self, forKey: .pendingPermission)
        pendingUserInput = try c.decodeIfPresent(RequestIdentity.self, forKey: .pendingUserInput)
        backgroundTasks = try c.decodeIfPresent([BackgroundTask].self, forKey: .backgroundTasks)
        diagnosticsExpired = try c.decodeIfPresent(Bool.self, forKey: .diagnosticsExpired)
        liveToolKey = try c.decodeIfPresent(String.self, forKey: .liveToolKey)
        liveToolProgress = try c.decodeIfPresent(ConversationBodyReference.self, forKey: .liveToolProgress)
        // An older server sends no activity, and this build may not name a newer one: the
        // turn, its asks and its background tasks then decide, as they did here before.
        guard authority == "current" else { activity = nil; return }
        if let sent = try? c.decodeIfPresent(ConversationActivity.self, forKey: .activity) { activity = sent }
        else if turnRunning == true { activity = pendingPermission != nil || pendingUserInput != nil ? .waitingForYou : .working }
        else { activity = backgroundTasks?.isEmpty == false ? .background : .idle }
    }
}
struct ConversationReadBoundary: Equatable, Sendable {
    let conversationID: String
    let throughSequence: Int
}

protocol ConversationServing: Sendable {
    func markConversationRead(_ id: String, through: Int) async throws -> Int
    func conversationSnapshot(_ id: String, lens: ConversationLens, transcript: Bool) async throws -> ConversationSnapshot
    func conversationLiveText(_ id: String, reference: ConversationBodyReference) async throws -> String
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt]
    func conversationPage(_ id: String, cursor: ConversationCursor) async throws -> ConversationPage
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage
    func conversationBody(_ id: String, reference: ConversationBodyReference) async throws -> ConversationBody
    func sendConversation(_ owner: ConversationOwner, message: ConversationSend) async throws -> ConversationDelivery
}

// Existing conversation detail and owner start-values contracts.
struct ConversationConfiguration: Decodable, Sendable {
    let machineId: String?
    let backendKey: String
    /// The backend can join a running turn. Older servers omit it; then Steer stays offered.
    let supportsSteer: Bool
    let model: String?
    let reasoningEffort: String?
    var heldPrompts: [HeldPrompt] = []
    let latestSequence: Int?
    let ownerReadThroughSequence: Int?
    struct HeldPrompt: Equatable, Decodable, Sendable {
        let heldPromptId: String
        let senderMessageId: String?
        let content: [ConversationBody.Piece]
        var queueReason: String? = nil
        /// The conversation's reason when its machine is away, such as "Waiting for Mac 1".
        var machineWaitingReason: String? = nil
        var text: String { content.compactMap(\.text).joined(separator: "\n") }
        /// Why the server held this message, in the owner's words.
        var note: String {
            if let machineWaitingReason { return "Queued · \(machineWaitingReason)" }
            switch queueReason {
            case "attachment": return "Queued · attachments wait for the turn to end"
            case "run_change": return "Queued · a model change waits for the turn to end"
            case "steer_refused": return "Queued · could not join the running turn"
            case "command_needs_its_own_turn": return "Queued · a command needs its own turn"
            default: return "Queued"
            }
        }
    }
    enum CodingKeys: String, CodingKey { case machineId, backendKey, supportsSteer, model, reasoningEffort, heldPrompts, latestSequence, ownerReadThroughSequence, machineWaitingReason }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        machineId = try values.decodeIfPresent(String.self, forKey: .machineId)
        latestSequence = try values.decodeIfPresent(Int.self, forKey: .latestSequence)
        ownerReadThroughSequence = try values.decodeIfPresent(Int.self, forKey: .ownerReadThroughSequence)
        backendKey = try values.decode(String.self, forKey: .backendKey)
        supportsSteer = try values.decodeIfPresent(Bool.self, forKey: .supportsSteer) ?? true
        model = try values.decodeIfPresent(String.self, forKey: .model)
        reasoningEffort = try values.decodeIfPresent(String.self, forKey: .reasoningEffort)
        heldPrompts = try values.decodeIfPresent([HeldPrompt].self, forKey: .heldPrompts) ?? []
        if let reason = try values.decodeIfPresent(String.self, forKey: .machineWaitingReason) {
            heldPrompts = heldPrompts.map { held in
                var held = held
                held.machineWaitingReason = reason
                return held
            }
        }
    }
}
extension ConversationConfiguration.HeldPrompt {
    private enum Keys: String, CodingKey { case heldPromptId, senderMessageId, content, text, queueReason }
    /// The server writes a message of plain text as `text`, and any other message as `content` pieces.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        heldPromptId = try values.decode(String.self, forKey: .heldPromptId)
        senderMessageId = try values.decodeIfPresent(String.self, forKey: .senderMessageId)
        if let pieces = try values.decodeIfPresent([ConversationBody.Piece].self, forKey: .content) { content = pieces }
        else { content = [.init(piece: "text", text: try values.decode(String.self, forKey: .text), fileName: nil)] }
        queueReason = try values.decodeIfPresent(String.self, forKey: .queueReason)
    }
}
struct ConversationRow: Identifiable, Equatable {
    let id: String
    let text: String
    let own: Bool
    let note: String?
    var senderLabel: String? = nil
    var previewText: String { (own ? "You: " : senderLabel.map { $0 + ": " } ?? "") + (text.isEmpty ? (pieces.compactMap(\.fileName) + attachments.compactMap(\.fileName)).joined(separator: ", ") : text) }
    var retryID: String? = nil
    /// A saved message that failed and can be removed.
    var failedID: String? = nil
    /// A failed saved message that can go back to the composer.
    var editableID: String? = nil
    var item: ConversationItem? = nil
    enum Presentation: Equatable { case message, narration, turn, workGroup, tool, system, credential, ticket }
    var body: ConversationBody? = nil
    var pieces: [ConversationBody.Piece] = []
    var presentation: Presentation = .message
    var breakBefore = false
    var scopeExpanded = false
    var scopeLoading = false
    /// Attachments still on the phone, shown as previews until the server has the message.
    var attachments: [ConversationSend.Piece] = []
}

struct ConversationReceipt: Decodable, Sendable {
    let senderMessageId: String
    let fate: String
    var sourceSequence: Int? = nil
}
struct ConversationRetainedRange: Encodable, Sendable {
    let scope: ConversationCursor.Scope
    let first: ConversationCursor.Order
    let last: ConversationCursor.Order
}
extension ConversationServing {
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage {
        throw APIError(status: 501, message: "Conversation history is unavailable.")
    }
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt] { [] }
}

/// Recognition may return after Stop or Cancel. Only the current capture may
/// produce draft text, and only finishing releases its buffered words.
struct ConversationSpeechDraft {
    private(set) var generation = 0
    private var words = ""
    mutating func begin() -> Int { cancel(); return generation }
    mutating func receive(_ text: String, generation: Int) {
        guard generation == self.generation else { return }
        words = text
    }
    mutating func finish(generation: Int) -> String? {
        guard generation == self.generation else { return nil }
        let result = words.trimmingCharacters(in: .whitespacesAndNewlines)
        cancel()
        return result
    }
    mutating func cancel() { generation += 1; words = "" }
}

/// The open tail's frames (conversation/views/api.py `_tail`): a snapshot of the newest
/// window, then changes against it. A reset or gap needs a fresh snapshot.
struct ConversationTailChanges: Decodable, Sendable {
    struct ScopeChanges: Decodable, Sendable { let scope: ConversationCursor.Scope; let itemKeys: [String]; let removedKeys: [String] }
    let lens: String
    let fromSequence: Int
    let coverage: ConversationCoverage
    let upserts: [ConversationItem]
    let scopeChanges: [ScopeChanges]
    let removedKeys: [String]
    let invalidatedScopes: [ConversationCursor.Scope]
    let status: ConversationStatus
    enum CodingKeys: String, CodingKey { case lens, fromSequence, coverage, upserts, scopeChanges, removedKeys, invalidatedScopes, status }
}
extension ConversationTailChanges {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        lens = try values.decode(String.self, forKey: .lens)
        fromSequence = try values.decode(Int.self, forKey: .fromSequence)
        coverage = try values.decode(ConversationCoverage.self, forKey: .coverage)
        upserts = try ConversationItem.lossyList(values, forKey: .upserts)
        scopeChanges = try values.decode([ScopeChanges].self, forKey: .scopeChanges)
        removedKeys = try values.decode([String].self, forKey: .removedKeys)
        invalidatedScopes = try values.decode([ConversationCursor.Scope].self, forKey: .invalidatedScopes)
        status = try values.decode(ConversationStatus.self, forKey: .status)
    }
}
enum ConversationTailFrame: Sendable {
    case snapshot(ConversationSnapshot)
    case changes(ConversationTailChanges)
    case reset
}
extension ConversationTailFrame {
    /// A subscription payload by its event name. Unknown events are ignored.
    init?(_ event: LiveEvent) throws {
        switch event.kind {
        case "snapshot": self = .snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: event.data))
        case "changes": self = .changes(try APIClient.decoder().decode(ConversationTailChanges.self, from: event.data))
        case "reset": self = .reset
        default: return nil
        }
    }
}

struct ConversationLiveOutput: Equatable, Codable, Sendable {
    let turnKey: String
    let reference: ConversationBodyReference
}
extension ConversationServing {
    func conversationLiveText(_ id: String, reference: ConversationBodyReference) async throws -> String { "" }
}

struct ConversationHeldChange: Decodable, Sendable {
    let fate: String?
    let discarded: Bool?
    let refusalReason: String?
    let reason: String?
}
