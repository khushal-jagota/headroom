// Maintained by hand. It mirrors the decision operations in server/tickets/contracts.ts.
import Foundation

struct DecisionHolder: Codable, Sendable, Equatable {
    let kind: String
    let id: String

    private enum CodingKeys: String, CodingKey {
        case kind, id
    }

    init(kind: String, id: String) {
        self.kind = kind
        self.id = id
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(String.self, forKey: .kind)
        guard kind == "owner" || kind == "chief" || kind == "manager" else {
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: values, debugDescription: "Unsupported kind")
        }
        id = try values.decode(String.self, forKey: .id)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(kind, forKey: .kind)
        try values.encode(id, forKey: .id)
    }
}

struct DecisionCommand: Codable, Sendable, Equatable {
    let decision: String
    let field: String
    let proposalID: Int
    let usesProposalRevision: Bool
    let nextCeiling: String?
    let nextHolder: DecisionHolder?
    let message: String?
    /// Pictures and files sent with the note, in the pieces a conversation message uses.
    let attachments: [ConversationSend.Piece]?

    private enum CodingKeys: String, CodingKey {
        case decision, field, nextCeiling, nextHolder, message, attachments, expectedProposalRevision
        /// The snake-case strategies read and write this key as `proposal_id`.
        case proposalID = "proposalId"
    }

    init(decision: String, field: String, proposalID: Int, usesProposalRevision: Bool = false, nextCeiling: String? = nil, nextHolder: DecisionHolder? = nil, message: String? = nil, attachments: [ConversationSend.Piece]? = nil) {
        self.decision = decision
        self.field = field
        self.proposalID = proposalID
        self.usesProposalRevision = usesProposalRevision
        self.nextCeiling = nextCeiling
        self.nextHolder = nextHolder
        self.message = message
        self.attachments = attachments
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        decision = try values.decode(String.self, forKey: .decision)
        guard decision == "approve" || decision == "send_back" else {
            throw DecodingError.dataCorruptedError(
                forKey: .decision, in: values, debugDescription: "Unsupported decision")
        }
        field = try values.decode(String.self, forKey: .field)
        let id = try values.decodeIfPresent(Int.self, forKey: .proposalID)
        usesProposalRevision = id == nil
        proposalID = try id ?? values.decode(Int.self, forKey: .expectedProposalRevision)
        nextCeiling = try values.decodeIfPresent(String.self, forKey: .nextCeiling)
        nextHolder = try values.decodeIfPresent(DecisionHolder.self, forKey: .nextHolder)
        message = try values.decodeIfPresent(String.self, forKey: .message)
        attachments = try values.decodeIfPresent([ConversationSend.Piece].self, forKey: .attachments)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(decision, forKey: .decision)
        try values.encode(field, forKey: .field)
        try values.encode(proposalID, forKey: usesProposalRevision ? .expectedProposalRevision : .proposalID)
        try values.encodeIfPresent(nextCeiling, forKey: .nextCeiling)
        try values.encodeIfPresent(nextHolder, forKey: .nextHolder)
        try values.encodeIfPresent(message, forKey: .message)
        try values.encodeIfPresent(attachments, forKey: .attachments)
    }
}

struct DecisionTransition: Codable, Sendable, Equatable {
    let stage: String
    let ceiling: String
    let ceilingHolder: DecisionHolder
    let ticketStatus: String
    let proposalID: Int
    let usesProposalRevision: Bool

    private enum CodingKeys: String, CodingKey {
        case stage, ceiling, ceilingHolder, ticketStatus, pendingProposalRevision
        case proposalID = "proposalId"
    }

    init(stage: String, ceiling: String, ceilingHolder: DecisionHolder, ticketStatus: String, proposalID: Int, usesProposalRevision: Bool = false) {
        self.stage = stage
        self.ceiling = ceiling
        self.ceilingHolder = ceilingHolder
        self.ticketStatus = ticketStatus
        self.proposalID = proposalID
        self.usesProposalRevision = usesProposalRevision
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        stage = try values.decode(String.self, forKey: .stage)
        ceiling = try values.decode(String.self, forKey: .ceiling)
        ceilingHolder = try values.decode(DecisionHolder.self, forKey: .ceilingHolder)
        ticketStatus = try values.decode(String.self, forKey: .ticketStatus)
        let id = try values.decodeIfPresent(Int.self, forKey: .proposalID)
        usesProposalRevision = id == nil
        proposalID = try id ?? values.decode(Int.self, forKey: .pendingProposalRevision)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(stage, forKey: .stage)
        try values.encode(ceiling, forKey: .ceiling)
        try values.encode(ceilingHolder, forKey: .ceilingHolder)
        try values.encode(ticketStatus, forKey: .ticketStatus)
        try values.encode(proposalID, forKey: usesProposalRevision ? .pendingProposalRevision : .proposalID)
    }
}

struct DecisionError: Codable, Sendable, Equatable {
    let code: String
    let message: String
    let detail: [String: DecisionJSONValue]

    private enum CodingKeys: String, CodingKey {
        case code, message, detail
    }

    init(code: String, message: String, detail: [String: DecisionJSONValue]) {
        self.code = code
        self.message = message
        self.detail = detail
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        code = try values.decode(String.self, forKey: .code)
        message = try values.decode(String.self, forKey: .message)
        detail = try values.decode([String: DecisionJSONValue].self, forKey: .detail)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(code, forKey: .code)
        try values.encode(message, forKey: .message)
        try values.encode(detail, forKey: .detail)
    }
}

struct DecisionReceipt: Codable, Sendable, Equatable {
    let operationId: String
    let ticketId: String
    let decision: String
    let field: String
    let proposalID: Int
    let usesProposalRevision: Bool
    let outcome: String
    let transition: DecisionTransition?
    let error: DecisionError?
    let createdAt: Int

    private enum CodingKeys: String, CodingKey {
        case operationId, ticketId, decision, field, outcome, transition, error, createdAt, expectedProposalRevision
        case proposalID = "proposalId"
    }

    init(operationId: String, ticketId: String, decision: String, field: String, proposalID: Int, usesProposalRevision: Bool = false, outcome: String, transition: DecisionTransition?, error: DecisionError?, createdAt: Int) {
        self.operationId = operationId
        self.ticketId = ticketId
        self.decision = decision
        self.field = field
        self.proposalID = proposalID
        self.usesProposalRevision = usesProposalRevision
        self.outcome = outcome
        self.transition = transition
        self.error = error
        self.createdAt = createdAt
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        operationId = try values.decode(String.self, forKey: .operationId)
        ticketId = try values.decode(String.self, forKey: .ticketId)
        decision = try values.decode(String.self, forKey: .decision)
        guard decision == "approve" || decision == "send_back" else {
            throw DecodingError.dataCorruptedError(
                forKey: .decision, in: values, debugDescription: "Unsupported decision")
        }
        field = try values.decode(String.self, forKey: .field)
        let id = try values.decodeIfPresent(Int.self, forKey: .proposalID)
        usesProposalRevision = id == nil
        proposalID = try id ?? values.decode(Int.self, forKey: .expectedProposalRevision)
        outcome = try values.decode(String.self, forKey: .outcome)
        guard outcome == "applied" || outcome == "refused" else {
            throw DecodingError.dataCorruptedError(
                forKey: .outcome, in: values, debugDescription: "Unsupported outcome")
        }
        transition = try values.decode(DecisionTransition?.self, forKey: .transition)
        error = try values.decode(DecisionError?.self, forKey: .error)
        createdAt = try values.decode(Int.self, forKey: .createdAt)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(operationId, forKey: .operationId)
        try values.encode(ticketId, forKey: .ticketId)
        try values.encode(decision, forKey: .decision)
        try values.encode(field, forKey: .field)
        try values.encode(proposalID, forKey: usesProposalRevision ? .expectedProposalRevision : .proposalID)
        try values.encode(outcome, forKey: .outcome)
        try values.encode(transition, forKey: .transition)
        try values.encode(error, forKey: .error)
        try values.encode(createdAt, forKey: .createdAt)
    }
}

struct DecisionOperationResponse: Codable, Sendable, Equatable {
    let receiptContract: Int
    let receipt: DecisionReceipt?

    private enum CodingKeys: String, CodingKey {
        case receiptContract, receipt
    }

    init(receiptContract: Int, receipt: DecisionReceipt?) {
        self.receiptContract = receiptContract
        self.receipt = receipt
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        receiptContract = try values.decode(Int.self, forKey: .receiptContract)
        guard receiptContract == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .receiptContract, in: values, debugDescription: "Unsupported receipt_contract")
        }
        receipt = try values.decode(DecisionReceipt?.self, forKey: .receipt)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(receiptContract, forKey: .receiptContract)
        try values.encode(receipt, forKey: .receipt)
    }
}

// Error detail retains its structured JSON rather than only its message.
indirect enum DecisionJSONValue: Codable, Sendable, Equatable {
    case null, bool(Bool), integer(Int64), number(Double), string(String)
    case array([DecisionJSONValue]), object([String: DecisionJSONValue])

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let decoded = try? value.decode(Bool.self) { self = .bool(decoded) }
        else if let decoded = try? value.decode(Int64.self) { self = .integer(decoded) }
        else if let decoded = try? value.decode(Double.self) { self = .number(decoded) }
        else if let decoded = try? value.decode(String.self) { self = .string(decoded) }
        else if let decoded = try? value.decode([DecisionJSONValue].self) { self = .array(decoded) }
        else { self = .object(try value.decode([String: DecisionJSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let decoded): try value.encode(decoded)
        case .integer(let decoded): try value.encode(decoded)
        case .number(let decoded): try value.encode(decoded)
        case .string(let decoded): try value.encode(decoded)
        case .array(let decoded): try value.encode(decoded)
        case .object(let decoded): try value.encode(decoded)
        }
    }
}
