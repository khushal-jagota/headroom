import Foundation

/// An inventory is useful before ActivityKit provides any update token.
struct LiveActivityTokens: Equatable, Sendable, Encodable {
    struct Activity: Equatable, Sendable, Encodable {
        let id: String
        let generation: Int?
        let state: String

        func encode(to encoder: Encoder) throws {
            var fields = encoder.container(keyedBy: CodingKeys.self)
            try fields.encode(id, forKey: .id)
            try fields.encode(generation, forKey: .generation)
            try fields.encode(state, forKey: .state)
        }
        private enum CodingKeys: String, CodingKey { case id, generation, state }
    }
    var pushToStart: String?
    var activities: [Activity] = []
    var selectedActivityID: String?
    var updateToken: String?
    /// Local observation watermark, encoded by the versioned report envelope.
    var observedGeneration: Int = 0

    enum CodingKeys: String, CodingKey {
        case pushToStart = "push_to_start_token", activities
        case selectedActivityID = "selected_activity_id", updateToken = "update_token"
    }
    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        try fields.encodeIfPresent(pushToStart, forKey: .pushToStart)
        try fields.encode(activities, forKey: .activities)
        try fields.encode(selectedActivityID, forKey: .selectedActivityID)
        try fields.encode(updateToken, forKey: .updateToken)
    }
}

struct LiveActivityReportResponse: Decodable, Sendable {
    let registered: Bool
    let applied: Bool
    let generation: Int
}
