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

    private enum Beat { case prompt, head, work, prose, other }

    init(rows: [ConversationRow], lens: ConversationLens) {
        var groups: [String: String] = [:]
        for row in rows where row.presentation == .workGroup { if let key = row.item?.key { groups[key] = row.id } }
        for row in rows {
            if row.presentation == .tool, let key = row.item?.workGroupKey, let group = groups[key] {
                steps[group, default: []].append(row)
            } else { shown.append(row) }
        }
        var previous: Beat?
        for row in shown {
            let beat = Self.beat(row)
            let gap: CGFloat
            if previous == nil { gap = 0 }
            // Prose straight after prose is set off by a short break, which the row draws.
            else if previous == .prose, beat == .prose || row.body?.kind == "agent_turn_started" { gap = 16 }
            else if beat == .prompt || beat == .head || previous == .prompt || previous == .prose { gap = 32 }
            else if previous == .head { gap = 8 }
            else if previous == .work, beat == .work { gap = 0 }
            else { gap = 16 }
            gapAbove[row.id] = gap
            previous = beat
        }
    }

    private static func beat(_ row: ConversationRow) -> Beat {
        if row.item == nil || row.own { return .prompt }
        let kind = row.body?.kind ?? row.item?.rowKind ?? ""
        if kind.hasPrefix("prompt") || kind == "agent_turn_started" { return .prompt }
        switch row.presentation {
        case .turn: return .head
        case .workGroup, .tool, .credential, .ticket: return .work
        case .narration: return .prose
        case .message: return kind == "agent_message" ? .prose : .work
        case .system:
            return ["background_task_started", "background_task_ended", "safety_check_refused", "system_notice", "command_reply",
                    "permission_ask", "user_input"].contains(kind) ? .work : .other
        }
    }
}
