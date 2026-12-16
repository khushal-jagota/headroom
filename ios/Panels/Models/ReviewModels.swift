import Foundation

/// Server-stamped skip marks carried on `GET /api/review/queue` and sent back to `POST /api/review-skips`.
/// Decoded without `.convertFromSnakeCase` so conversation ID keys (e.g. `c_...`) stay intact.
struct ReviewSkipWireMarks: Codable, Equatable, Sendable {
    struct Proposal: Codable, Equatable, Sendable {
        let identity: String
        let order: [Double]

        func later(than other: Proposal) -> Bool {
            guard order.count == 2, other.order.count == 2 else { return false }
            return order[0] > other.order[0] || (order[0] == other.order[0] && order[1] > other.order[1])
        }
    }

    var proposal: Proposal?
    var messages: [String: Int?]
    var asks: [String: Double]

    private enum CodingKeys: String, CodingKey { case proposal, messages, asks }

    init(proposal: Proposal? = nil, messages: [String: Int?] = [:], asks: [String: Double] = [:]) {
        self.proposal = proposal
        self.messages = messages
        self.asks = asks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        proposal = try c.decodeIfPresent(Proposal.self, forKey: .proposal)
        messages = try c.decodeIfPresent([String: Int?].self, forKey: .messages) ?? [:]
        asks = try c.decodeIfPresent([String: Double].self, forKey: .asks) ?? [:]
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let proposal { try c.encode(proposal, forKey: .proposal) } else { try c.encodeNil(forKey: .proposal) }
        try c.encode(messages, forKey: .messages)
        try c.encode(asks, forKey: .asks)
    }

    private static func laterSequence(_ left: Int?, _ right: Int?) -> Bool {
        guard let left else { return false }
        return right.map { left > $0 } ?? true
    }

    /// Merges two unsent local skip marks for the same entry (for example, skipping two cards of
    /// one Ticket offline before the server accepts them).
    func merged(_ other: ReviewSkipWireMarks) -> ReviewSkipWireMarks {
        var next = self
        for (conversation, sequence) in other.messages {
            if let held = next.messages[conversation], !Self.laterSequence(sequence, held) { continue }
            next.messages[conversation] = sequence
        }
        for (conversation, raised) in other.asks {
            next.asks[conversation] = max(raised, next.asks[conversation] ?? raised)
        }
        if let theirs = other.proposal,
           next.proposal.map({ theirs.later(than: $0) || (!$0.later(than: theirs) && theirs.identity > $0.identity) }) ?? true {
            next.proposal = theirs
        }
        return next
    }

    /// True while this unsent local skip mark still covers `item` (no newer proposal, message, or ask).
    func covers(_ item: ReviewItem) -> Bool {
        let part = item.effectiveSkipMark
        if let now = part.proposal {
            guard let held = proposal else { return false }
            return now.identity == held.identity || !now.later(than: held)
        }
        if let (conversation, sequence) = part.messages.first {
            guard let held = messages[conversation] else { return false }
            return !Self.laterSequence(sequence, held)
        }
        if let (conversation, raised) = part.asks.first {
            guard let held = asks[conversation] else { return false }
            return raised <= held
        }
        return false
    }
}

/// Preserves arbitrary JSON so `pending_ask` can decode via `APIClient.decoder()` while the
/// enclosing `ReviewQueueResponse` decodes with plain `JSONDecoder()` to preserve dictionary keys.
private enum RawJSONValue: Codable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([RawJSONValue])
    case object([String: RawJSONValue])

    init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if single.decodeNil() { self = .null }
        else if let value = try? single.decode(Bool.self) { self = .bool(value) }
        else if let value = try? single.decode(Int64.self) { self = .int(value) }
        else if let value = try? single.decode(Double.self) { self = .double(value) }
        else if let value = try? single.decode(String.self) { self = .string(value) }
        else if let value = try? single.decode([RawJSONValue].self) { self = .array(value) }
        else if let value = try? single.decode([String: RawJSONValue].self) { self = .object(value) }
        else { self = .null }
    }

    func encode(to encoder: Encoder) throws {
        var single = encoder.singleValueContainer()
        switch self {
        case .null: try single.encodeNil()
        case .bool(let value): try single.encode(value)
        case .int(let value): try single.encode(value)
        case .double(let value): try single.encode(value)
        case .string(let value): try single.encode(value)
        case .array(let value): try single.encode(value)
        case .object(let value): try single.encode(value)
        }
    }
}

// MARK: Server-owned Review queue wire contract (GET /api/review/queue)

struct ReviewQueueCounts: Codable, Equatable, Sendable {
    let newEntries: Int
    let skippedEntries: Int
    let newCards: Int
    let skippedCards: Int

    private enum CodingKeys: String, CodingKey {
        case newEntries = "new_entries"
        case skippedEntries = "skipped_entries"
        case newCards = "new_cards"
        case skippedCards = "skipped_cards"
    }
}

struct ReviewQueueProposal: Decodable, Equatable, Sendable {
    let ticketId: String
    let field: String
    let title: String
    let waitingSince: Double
    let proposalField: String
    let proposalID: Int
    let identity: String
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case ticketId = "ticket_id"
        case field, title
        case waitingSince = "waiting_since"
        case proposalField = "proposal_field"
        case proposalID = "proposal_id"
        case proposalRevision = "proposal_revision"
        case identity, skipped
        case skipMark = "skip_mark"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        ticketId = try values.decode(String.self, forKey: .ticketId)
        field = try values.decode(String.self, forKey: .field)
        title = try values.decode(String.self, forKey: .title)
        waitingSince = try values.decode(Double.self, forKey: .waitingSince)
        proposalField = try values.decode(String.self, forKey: .proposalField)
        proposalID = try values.decodeIfPresent(Int.self, forKey: .proposalID)
            ?? values.decode(Int.self, forKey: .proposalRevision)
        identity = try values.decode(String.self, forKey: .identity)
        skipped = try values.decode(Bool.self, forKey: .skipped)
        skipMark = try values.decode(ReviewSkipWireMarks.self, forKey: .skipMark)
    }
}

struct ReviewQueueMessage: Codable, Equatable, Sendable {
    let conversationId: String
    let addressId: String
    let addressCurrent: Bool
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let latestSequence: Int?
    let ownerReadThroughSequence: Int
    let recap: String
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case conversationId = "conversation_id"
        case addressId = "address_id"
        case addressCurrent = "address_current"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case latestSequence = "latest_sequence"
        case ownerReadThroughSequence = "owner_read_through_sequence"
        case recap, skipped
        case skipMark = "skip_mark"
    }
}

struct ReviewQueueAsk: Decodable, Equatable, Sendable {
    let conversationId: String
    let addressId: String?
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let recap: String
    let pendingAsk: ViewPendingAsk?
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case conversationId = "conversation_id"
        case addressId = "address_id"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case recap
        case pendingAsk = "pending_ask"
        case skipped
        case skipMark = "skip_mark"
    }

    init(conversationId: String, addressId: String?, ownerKind: String, ownerId: String, title: String,
         waitingSince: Double, recap: String, pendingAsk: ViewPendingAsk?, skipped: Bool, skipMark: ReviewSkipWireMarks) {
        self.conversationId = conversationId; self.addressId = addressId; self.ownerKind = ownerKind
        self.ownerId = ownerId; self.title = title; self.waitingSince = waitingSince; self.recap = recap
        self.pendingAsk = pendingAsk; self.skipped = skipped; self.skipMark = skipMark
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        conversationId = try c.decode(String.self, forKey: .conversationId)
        addressId = try c.decodeIfPresent(String.self, forKey: .addressId)
        ownerKind = try c.decode(String.self, forKey: .ownerKind)
        ownerId = try c.decode(String.self, forKey: .ownerId)
        title = try c.decode(String.self, forKey: .title)
        waitingSince = try c.decode(Double.self, forKey: .waitingSince)
        recap = try c.decode(String.self, forKey: .recap)
        skipped = try c.decode(Bool.self, forKey: .skipped)
        skipMark = try c.decode(ReviewSkipWireMarks.self, forKey: .skipMark)
        if let raw = try c.decodeIfPresent(RawJSONValue.self, forKey: .pendingAsk),
           case .object = raw,
           let data = try? JSONEncoder().encode(raw) {
            pendingAsk = try? APIClient.decoder().decode(ViewPendingAsk.self, from: data)
        } else {
            pendingAsk = nil
        }
    }
}

struct ReviewQueueTicketEntry: Decodable, Equatable, Sendable {
    let id: String
    let title: String
    let stage: String
    let waitingSince: Double
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks
    let proposal: ReviewQueueProposal?
    let messages: [ReviewQueueMessage]
    let ask: ReviewQueueAsk?

    private enum CodingKeys: String, CodingKey {
        case id, title, stage
        case waitingSince = "waiting_since"
        case skipped
        case skipMark = "skip_mark"
        case proposal, messages, ask
    }
}

struct ReviewQueueConversationEntry: Decodable, Equatable, Sendable {
    let id: String
    let addressId: String
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks
    let message: ReviewQueueMessage?
    let ask: ReviewQueueAsk?

    private enum CodingKeys: String, CodingKey {
        case id
        case addressId = "address_id"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case skipped
        case skipMark = "skip_mark"
        case message, ask
    }
}

enum ReviewQueueEntry: Decodable, Equatable, Sendable {
    case ticket(ReviewQueueTicketEntry)
    case conversation(ReviewQueueConversationEntry)

    private enum CodingKeys: String, CodingKey { case kind }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "ticket": self = .ticket(try ReviewQueueTicketEntry(from: decoder))
        case "conversation": self = .conversation(try ReviewQueueConversationEntry(from: decoder))
        case let other: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown review entry kind \(other)")
        }
    }
}

struct ReviewQueueResponse: Decodable, Equatable, Sendable {
    let available: Bool
    let installationId: String?
    let runningWorkerCount: Int?
    let counts: ReviewQueueCounts?
    let entries: [ReviewQueueEntry]

    private enum CodingKeys: String, CodingKey {
        case available
        case installationId = "installation_id"
        case runningWorkerCount = "running_worker_count"
        case counts, entries
    }

    /// Plain `JSONDecoder()` keeps conversation ID dictionary keys inside `skip_mark` intact.
    static func decode(_ data: Data) throws -> ReviewQueueResponse {
        try JSONDecoder().decode(ReviewQueueResponse.self, from: data)
    }

    /// Projects the server queue into atomic iPhone cards in exact server order. Returns nil when
    /// the server marks the queue unavailable so the phone fails closed instead of showing "All clear".
    func reviewResponse(current: Bool) -> ReviewResponse? {
        guard available else { return nil }
        var items: [ReviewItem] = []
        var ticketsWithOtherParts: Set<String> = []
        for entry in entries {
            switch entry {
            case .ticket(let ticket):
                if !ticket.messages.isEmpty || ticket.ask != nil { ticketsWithOtherParts.insert(ticket.id) }
                if let proposal = ticket.proposal {
                    var item = ReviewItem(reviewItemType: "proposal", ticketId: proposal.ticketId, field: proposal.field,
                                          title: proposal.title, waitingSince: proposal.waitingSince, proposalID: proposal.proposalID)
                    item.serverSkipped = proposal.skipped
                    item.skipMark = proposal.skipMark
                    item.proposalIdentity = proposal.identity
                    items.append(item)
                }
                for message in ticket.messages { items.append(Self.messageItem(message)) }
                if let ask = ticket.ask { items.append(Self.askItem(ask)) }
            case .conversation(let conversation):
                if let message = conversation.message { items.append(Self.messageItem(message)) }
                if let ask = conversation.ask { items.append(Self.askItem(ask)) }
            }
        }
        return ReviewResponse(items: items, runningWorkerCount: runningWorkerCount ?? 0,
                              ticketsWithMessagesOrAsk: ticketsWithOtherParts,
                              installationId: installationId, current: current,
                              entryTotal: (counts?.newEntries ?? 0) + (counts?.skippedEntries ?? 0))
    }

    private static func messageItem(_ message: ReviewQueueMessage) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "message", title: message.title, waitingSince: message.waitingSince,
                              conversationId: message.conversationId, ownerKind: message.ownerKind, ownerId: message.ownerId,
                              ownerReadThroughSequence: message.ownerReadThroughSequence, addressCurrent: message.addressCurrent)
        item.addressId = message.addressId
        item.recap = message.recap
        item.latestOwnerMessageSequence = message.latestSequence
        item.serverSkipped = message.skipped
        item.skipMark = message.skipMark
        return item
    }

    private static func askItem(_ ask: ReviewQueueAsk) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "ask", title: ask.title, waitingSince: ask.waitingSince,
                              conversationId: ask.conversationId, ownerKind: ask.ownerKind, ownerId: ask.ownerId)
        item.addressId = ask.addressId
        item.recap = ask.recap
        item.pendingAsk = ask.pendingAsk?.state
        item.keyRequest = ask.pendingAsk?.keyRequest
        item.serverSkipped = ask.skipped
        item.skipMark = ask.skipMark
        return item
    }
}

enum ReviewResources {
    /// The server-owned Review queue. Version probing refreshes it on every Review-affecting change.
    static let queue = ResourceRegistration<ReviewQueueResponse>(key: "/api/review/queue", decode: ReviewQueueResponse.decode)
}

/// The Review queue projected from `GET /api/review/queue`.
struct ReviewResponse: Equatable, Sendable {
    /// One card per purpose, in server order.
    let items: [ReviewItem]
    let runningWorkerCount: Int
    /// Ticket IDs that also hold an unread message or an ask, so deciding their proposal alone
    /// does not clear the Ticket entry from the Review badge.
    var ticketsWithMessagesOrAsk: Set<String> = []
    /// The server installation the queue came from; offline skips are stored under it.
    var installationId: String? = nil
    /// The queue came from the server in this app run, not from the copy saved on the phone.
    var current = false
    /// Total server Review entries (`new_entries + skipped_entries`).
    var entryTotal = 0

    /// The Review badge: the server's entry count, less Ticket entries whose only wait is a
    /// proposal with an unsent decision in the outbox.
    func reviewBadge(count: Int, pendingDecisionTickets: Set<String>) -> Int {
        max(0, count - pendingDecisionTickets.subtracting(ticketsWithMessagesOrAsk).count)
    }
}

/// One native card with one purpose: a proposal, one conversation's unread run, or an ask.
/// The cards of one entry keep their own identities, timestamps, and server-stamped skip marks.
struct ReviewItem: Identifiable, Equatable, Sendable {
    let reviewItemType: String
    var ticketId: String = ""
    var field: String = ""
    let title: String
    let waitingSince: Double
    let proposalID: Int?
    var conversationId: String? = nil
    var addressId: String? = nil
    var ownerKind: String? = nil
    var ownerId: String? = nil
    var recap: String? = nil
    /// The read boundary the server reported; the unread run starts after it.
    var ownerReadThroughSequence = 0
    /// False when the owner has moved on to another conversation: read only.
    var addressCurrent = true
    /// The newest message to the owner when the queue was built: the Mark read bound for a
    /// message card that never read its run.
    var latestOwnerMessageSequence: Int? = nil
    /// The ask the server carried, for an ask card that cannot read its conversation.
    var pendingAsk: ReviewAskState? = nil
    /// The pending key request the server carried. It outlives its turn, so the ask card draws
    /// it from here and not from the conversation read.
    var keyRequest: ConversationBody? = nil
    /// Whether the server marked this card skipped in `GET /api/review/queue`.
    var serverSkipped = false
    /// Server-stamped skip mark to send back to `POST /api/review-skips`.
    var skipMark: ReviewSkipWireMarks? = nil
    /// Canonical server proposal identity (`JSON.stringify([ticketId, field, proposalField, createdAt, proposalID])`).
    var proposalIdentity: String? = nil

    var isProposal: Bool { reviewItemType == "proposal" }
    var isMessage: Bool { reviewItemType == "message" }
    func unreadRunIsCovered(through: Int) -> Bool {
        guard let latestOwnerMessageSequence else { return false }
        return through > ownerReadThroughSequence && through >= latestOwnerMessageSequence
    }
    var isAsk: Bool { reviewItemType == "ask" }
    /// An ask whose record holds no time waits last, under this time. Every such ask in a
    /// conversation shares one identity, so a new one cannot be told from an answered one.
    static let unknownAskTime: Double = 9_007_199_254_740_991
    var id: String {
        switch reviewItemType {
        case "message": "message:\(conversationId ?? ""):\(waitingSince)"
        case "ask": "ask:\(conversationId ?? ""):\(waitingSince)"
        default: "\(ticketId):\(field):\(waitingSince)" + (proposalID.map { ":proposal:\($0)" } ?? "")
        }
    }
    /// The server-stamped skip mark, falling back to this card's own fields in synthetic tests.
    var effectiveSkipMark: ReviewSkipWireMarks {
        if let skipMark { return skipMark }
        switch reviewItemType {
        case "message":
            return ReviewSkipWireMarks(messages: [conversationId ?? "": latestOwnerMessageSequence])
        case "ask":
            return ReviewSkipWireMarks(asks: [conversationId ?? "": waitingSince])
        default:
            return ReviewSkipWireMarks(proposal: .init(identity: proposalIdentity ?? id,
                                                       order: [waitingSince, Double(proposalID ?? 0)]))
        }
    }
    /// The Ticket this card belongs to, if any; it names the card's Open ticket link.
    var owningTicketID: String? {
        if isProposal { return ticketId }
        return ownerKind == "ticket" ? ownerId : nil
    }
    var owner: ConversationOwner? {
        switch ownerKind {
        case "chief": return .chief
        case "manager": return ownerId.map(ConversationOwner.manager)
        case "ticket": return ownerId.map(ConversationOwner.ticket)
        default: return nil
        }
    }
    init(reviewItemType: String, ticketId: String = "", field: String = "", title: String, waitingSince: Double, proposalID: Int? = nil, conversationId: String? = nil, ownerKind: String? = nil, ownerId: String? = nil, ownerReadThroughSequence: Int = 0, addressCurrent: Bool = true, serverSkipped: Bool = false) {
        self.reviewItemType = reviewItemType; self.ticketId = ticketId; self.field = field; self.title = title; self.waitingSince = waitingSince
        self.proposalID = proposalID.flatMap { $0 > 0 ? $0 : nil }
        self.conversationId = conversationId; self.ownerKind = ownerKind; self.ownerId = ownerId
        self.ownerReadThroughSequence = ownerReadThroughSequence; self.addressCurrent = addressCurrent
        self.serverSkipped = serverSkipped
    }
}

/// The ask an agent's running turn waits on, read from its conversation as the web's
/// ReviewAskCard reads it (`GET /api/conversation/conversations/{id}`).
struct ReviewAskState: Decodable, Equatable, Sendable {
    struct PermissionOption: Codable, Equatable, Sendable { let optionId: String; let label: String; let optionKind: String }
    struct Permission: Codable, Equatable, Sendable {
        let askId: String
        let title: String
        let detail: String?
        let options: [PermissionOption]
        var orderedOptions: [PermissionOption] {
            let once = options.filter { $0.optionKind == "allow_once" }
            let other = options.filter { $0.optionKind != "allow_once" && !$0.optionKind.hasPrefix("reject") }
            return once + other + options.filter { $0.optionKind.hasPrefix("reject") }
        }
    }
    struct Option: Codable, Equatable, Sendable { let label: String; let description: String? }
    struct Question: Codable, Equatable, Sendable {
        let questionId: String
        let header: String?
        let question: String
        let options: [Option]
        let multiSelect: Bool
        let allowOther: Bool
        /// The owner may answer in words.
        var takesWords: Bool { allowOther }
    }
    struct UserInput: Codable, Equatable, Sendable { let requestId: String; let questions: [Question] }
    let isRunning: Bool
    let pendingPermissionAsk: Permission?
    let pendingUserInput: UserInput?
    var waiting: Bool { pendingPermissionAsk != nil || pendingUserInput != nil }
    /// Which ask this is: its permission ask ID or its question's request ID.
    var askIdentity: String? { pendingPermissionAsk?.askId ?? pendingUserInput?.requestId }
}
