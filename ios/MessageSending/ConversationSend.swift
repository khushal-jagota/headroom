import Foundation

// The message a Chief, Manager or Ticket conversation receives from the owner.
// The app's composer and the share sheet both send this shape.
enum ConversationOwner: Codable, Hashable, Sendable {
    case chief, manager(String), ticket(String)
    var path: String {
        switch self {
        case .chief: return "/api/chief/conversation"
        case .manager(let id): return "/api/managers/\(id)/conversation"
        case .ticket(let id): return "/api/tickets/\(id)/conversation"
        }
    }
}
struct ConversationSend: Codable, Sendable {
    let conversationId: String?
    let content: [Piece]
    var senderLabel = "You"
    var mode = "steer"
    var backendKey: String? = nil
    var model: String? = nil
    var reasoningEffort: String? = nil
    // Presence distinguishes an explicit reset from an unchanged omitted effort.
    var reasoningEffortIsSet = false
    let senderMessageId: String
    let sentAtUnixMilliseconds: Int64
    var ownerReadThroughSequence: Int? = nil
    /// A resend names the refused row it sends again, so the view folds that row away.
    var reconcilesSequence: Int? = nil
    struct Piece: Codable, Equatable, Sendable {
        var piece = "text"
        var text: String? = nil
        var data: String? = nil
        var mediaType: String? = nil
        var fileName: String? = nil
        var localVideo: SavedVideo? = nil
        var uploadId: String? = nil
        var preparationError: String? = nil
        /// A photo's or video's shown size in pixels. The chat draws its box at this size
        /// before the stored copy loads.
        var width: Int? = nil
        var height: Int? = nil
    }
}
extension ConversationSend {
    enum CodingKeys: String, CodingKey {
        case conversationId, content, senderLabel, mode, backendKey, model, reasoningEffort
        case senderMessageId, sentAtUnixMilliseconds, ownerReadThroughSequence, reconcilesSequence
    }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        conversationId = try c.decodeIfPresent(String.self, forKey: .conversationId)
        content = try c.decode([Piece].self, forKey: .content)
        senderLabel = try c.decodeIfPresent(String.self, forKey: .senderLabel) ?? "You"
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "steer"
        backendKey = try c.decodeIfPresent(String.self, forKey: .backendKey)
        model = try c.decodeIfPresent(String.self, forKey: .model)
        reasoningEffort = try c.decodeIfPresent(String.self, forKey: .reasoningEffort)
        reasoningEffortIsSet = c.contains(.reasoningEffort)
        senderMessageId = try c.decode(String.self, forKey: .senderMessageId)
        sentAtUnixMilliseconds = try c.decode(Int64.self, forKey: .sentAtUnixMilliseconds)
        ownerReadThroughSequence = try c.decodeIfPresent(Int.self, forKey: .ownerReadThroughSequence)
        reconcilesSequence = try c.decodeIfPresent(Int.self, forKey: .reconcilesSequence)
    }
    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(conversationId, forKey: .conversationId)
        try c.encode(content, forKey: .content); try c.encode(senderLabel, forKey: .senderLabel)
        try c.encode(mode, forKey: .mode); try c.encodeIfPresent(backendKey, forKey: .backendKey)
        try c.encodeIfPresent(model, forKey: .model)
        if let reasoningEffort { try c.encode(reasoningEffort, forKey: .reasoningEffort) }
        else if reasoningEffortIsSet { try c.encodeNil(forKey: .reasoningEffort) }
        try c.encode(senderMessageId, forKey: .senderMessageId)
        try c.encode(sentAtUnixMilliseconds, forKey: .sentAtUnixMilliseconds)
        try c.encodeIfPresent(ownerReadThroughSequence, forKey: .ownerReadThroughSequence)
        try c.encodeIfPresent(reconcilesSequence, forKey: .reconcilesSequence)
    }
}

struct ConversationDelivery: Decodable, Sendable {
    let conversationId: String?
    let fate: String
    let refusalReason: String?
    var reason: String? = nil
    var accepted: Bool { ["accepted", "recorded", "started", "injected", "queued"].contains(fate) }
    static let unconfirmedNote = "Delivery unconfirmed"
    static func refusalText(_ reason: String?) -> String {
        switch reason {
        case "backend_did_not_start": "agent could not start"
        case "model_resolution_failed": "model is unavailable"
        case "session_did_not_load": "conversation could not load"
        case "write_to_backend_failed": "agent could not receive the message"
        case "no_such_conversation": "conversation is unavailable"
        case "no_running_turn_to_steer_into": "no turn is running"
        case "backend_cannot_steer", "running_turn_cannot_accept_steer", "message_cannot_be_steered": "try Queue instead"
        case "running_turn_changed_before_steer": "the running turn changed"
        case "backend_rejected_steer": "agent could not accept steering"
        case "refused_before_acceptance": "Panels refused this message"
        case "recipient_unavailable": "the recipient no longer exists"
        case "machine_unavailable": "its machine can no longer join"
        case "conversation_save_failed": "the conversation could not save"
        case "home_restarted_before_acceptance": "Panels restarted before it accepted this message"
        case "recipient_conversation_replaced": "the recipient's conversation was replaced"
        default: reason?.replacingOccurrences(of: "_", with: " ") ?? "agent could not receive the message"
        }
    }
}
