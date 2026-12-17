import CoreGraphics

/// Where each row stands in the thread (ProjectedTranscript.svelte's rhythm): the gap above
/// it, and which rows are a run's steps, drawn inside that run's card rather than on their own.
struct ConversationThreadLayout {
    private(set) var shown: [ConversationRow] = []
    private(set) var steps: [String: [ConversationRow]] = [:]
    private(set) var gapAbove: [String: CGFloat] = [:]

    static let dividerHeight: CGFloat = 16
    static let contentSpacing: CGFloat = 6

    /// An older reply can add a divider inside the former first row.
    /// Keep the text below it at the same position on screen.
    func textInset(for row: ConversationRow) -> CGFloat {
        let divider = row.breakBefore ? Self.dividerHeight + Self.contentSpacing : 0
        return (gapAbove[row.id] ?? 0) + divider
    }

    private enum Beat { case own, head, work, prose, other }

    /// The server's turn is the one boundary of a piece of work: "Worked for" heads it, and the
    /// turn's gap marks where it starts and where it ends. Inside one turn, rows stay together.
    /// Apart from that, only the person's own message stands a turn's gap from what is around
    /// it, and a message keeps its time-and-Copy room under it.
    private enum Beat { case own, head, work, prose, other }

    /// The server's turn is the one boundary of a piece of work: "Worked for" heads it, and the
    /// turn's gap marks where it starts and where it ends. Inside one turn, rows stay together.
    /// Apart from that, only the person's own message stands a turn's gap from what is around
    /// it, and a message keeps its time-and-Copy room under it.
    init(rows: [ConversationRow], lens: ConversationLens) {
        var groups: [String: String] = [:]
        for row in rows where row.presentation == .workGroup { if let key = row.item?.key { groups[key] = row.id } }
        for row in rows {
            if row.presentation == .tool, let key = row.item?.workGroupKey, let group = groups[key] {
                steps[group, default: []].append(row)
            } else { shown.append(row) }
        }
        // The server places a turn at the row that opens it, and that row belongs to it.
        var openedTurns: [Int: String] = [:]
        for row in rows where row.presentation == .turn {
            if let item = row.item, let sequence = item.order?.sequence ?? item.sourceSequence { openedTurns[sequence] = item.key }
        }
        var previous: Beat?
        var previousTurn: String?
        for row in shown {
            let beat = Self.beat(row)
            let turn = Self.turn(of: row, openedTurns: openedTurns, previous: previousTurn)
            let gap: CGFloat
            if previous == nil { gap = 0 }
            // Prose straight after prose in one turn is set off by a short break, which the row draws.
            else if previous == .prose, beat == .prose, turn == previousTurn { gap = 16 }
            else if beat == .own || previous == .own || previous == .prose || turn != previousTurn { gap = 32 }
            else if previous == .head { gap = 8 }
            else if previous == .work, beat == .work { gap = 0 }
            else { gap = 16 }
            gapAbove[row.id] = gap
            previous = beat
            previousTurn = turn
        }
    }

    /// The server's turn a row belongs to. A row the server has not recorded yet is either the
    /// person's own message or the agent's text still arriving, which goes on in the turn before it.
    private static func turn(of row: ConversationRow, openedTurns: [Int: String], previous: String?) -> String? {
        guard let item = row.item else { return row.own ? nil : previous }
        if row.presentation == .turn { return item.key }
        if item.kind == "row", let sequence = item.order?.sequence ?? item.sourceSequence, let opened = openedTurns[sequence] { return opened }
        return item.turnKey
    }

    private static func beat(_ row: ConversationRow) -> Beat {
        if row.own { return .own }
        // The agent's text still arriving.
        if row.item == nil { return .other }
        let kind = row.body?.kind ?? row.item?.rowKind ?? ""
        switch row.presentation {
        case .turn: return .head
        case .workGroup, .tool, .credential, .ticket: return .work
        case .narration: return .prose
        // A message from another agent or from Panels is one item row, like a step.
        case .message: return kind == "agent_message" ? .prose : .work
        case .system:
            return ["background_task_started", "background_task_ended", "safety_check_refused", "system_notice", "command_reply",
                    "permission_ask", "user_input", "agent_turn_started"].contains(kind) ? .work : .other
        }
    }
}
