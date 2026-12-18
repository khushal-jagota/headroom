import Foundation

/// The conversation items' icon set: the design's 16-point symbols, drawn from the same
/// paths as the web (web/src/components/conversation/items/ItemIcon.svelte), so the two
/// apps draw the same marks. Tool kinds without a design symbol keep their 24-point glyph.
enum ConversationItemIconName: String, CaseIterable, Sendable {
    case read, search, exec, edit, agent, ticket, background, shield, shieldX, question, key, command
    case info, panels, message, model, compact, check, sendBack, clock, stop, copy, dots, eye, chevron
}

/// One mark: a named 16-point icon or a tool's 24-point glyph.
enum ConversationItemMark: Equatable, Sendable {
    case icon(ConversationItemIconName)
    case glyph(ConversationToolKind)
}

/// One conversation item, as one sentence: icon · label · preview, and how it ended.
/// The words are the web's (web/src/components/conversation/ConversationTranscript.svelte
/// and items/), so both apps say the same thing about the same record.
struct ConversationItemLine: Equatable {
    enum Status: Equatable { case done, running, waiting }
    var mark: ConversationItemMark
    var status: Status = .done
    var label: String
    var preview: String? = nil
    /// The preview is the exact thing acted on (a command, a path), set in mono.
    var previewLiteral = false
    /// How it ended, after the preview ("2 matches", "Failed"), in system ink.
    var ended: String? = nil
}

/// A line that says what happened to the turn or the thread rather than what anyone said:
/// a mark, then the words, in system ink.
struct ConversationStatusLine: Equatable {
    enum Mark: Equatable { case ring, dot, failure, waiting, icon(ConversationItemIconName) }
    var mark: Mark?
    var words: String
}

enum ConversationItemPresentation {
    /// An elapsed time as the web says it: "45s", "2m", "2m 5s", "1h 3m".
    static func duration(_ seconds: Int) -> String {
        if seconds >= 3600 { return "\(seconds / 3600)h \((seconds % 3600) / 60)m" }
        if seconds >= 60 { return seconds % 60 == 0 ? "\(seconds / 60)m" : "\(seconds / 60)m \(seconds % 60)s" }
        return "\(seconds)s"
    }
    /// How the line names the other agent of a message between agents: a Ticket or a Manager
    /// by its title once read, the Chief as "Chief", otherwise the name in the label Panels wrote.
    static func agentName(_ principal: ConversationBody.Principal?, senderLabel: String?, title: String?) -> String {
        if principal?.kind == "chief" { return "Chief" }
        if let title = title?.trimmingCharacters(in: .whitespaces), !title.isEmpty { return title }
        let fromLabel = nameFromSenderLabel(senderLabel ?? "")
        if !fromLabel.isEmpty { return fromLabel }
        switch principal?.kind {
        case "ticket": return "Ticket \(principal!.id)"
        case "manager": return "Manager \(principal!.id)"
        default: return principal?.id ?? "another agent"
        }
    }

    /// `Worker on "Title" (ticket t_…), under Chief` and `Manager "Title" (manager m_…)` give
    /// their title; any other label is kept.
    static func nameFromSenderLabel(_ label: String) -> String {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        guard let expression = try? NSRegularExpression(pattern: #"^(?:Worker on|Manager) "(.+)" \((?:ticket|manager) [^)]+\)"#),
              let match = expression.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
              let range = Range(match.range(at: 1), in: trimmed) else { return trimmed }
        return String(trimmed[range])
    }

    /// A message as one plain line: Markdown marks and line breaks dropped.
    static func oneLine(_ text: String) -> String {
        text.replacingOccurrences(of: #"`([^`]*)`"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"(\*\*|__)(.+?)\1"#, with: "$2", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// Whether a line's preview, cut at its width, could leave words out.
    static func saysMoreThanItsLine(_ text: String) -> Bool { text.contains("\n") || text.count > 72 }

    /// How a background task ended, when that is not the ordinary end.
    static func taskEnding(_ status: String?) -> String? {
        if status == "timed_out" { return "Timed out" }
        return status == "failed" ? "Failed" : status == "killed" || status == "stopped" ? "Stopped" : nil
    }

    /// A background task or a Codex subagent: one row from start to end. `gone` is a task with
    /// no ending that the conversation no longer runs: it stops turning.
    static func backgroundTask(_ body: ConversationBody, gone: Bool) -> ConversationItemLine {
        let subagent = body.kind == "background_task_started" && body.launchesSubagent == true
        let status = body.kind == "background_task_ended" ? (body.taskStatus ?? "completed") : body.taskStatus
        return ConversationItemLine(mark: .icon(subagent ? .agent : .background), status: status == nil && !gone ? .running : .done,
            label: subagent ? ConversationToolPresentation.subagentLabel : "Background task",
            preview: body.taskDescription, ended: taskEnding(status))
    }

    /// A message this agent sent another agent. A send Panels could not deliver ends "Failed".
    static func messageSent(_ body: ConversationBody, name: String) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.message), label: "Message sent", preview: "to \(name)",
            ended: body.deliveryFailure?.isEmpty == false ? "Failed" : nil)
    }

    /// A message from another agent. One that did not reach this agent says what became of it.
    static func messageReceived(_ body: ConversationBody, name: String) -> ConversationItemLine {
        let outcome: String? = switch body.kind {
        case "prompt_refused": "Not delivered"
        case "prompt_uncertain": "Not confirmed"
        case "prompt_discarded": "Discarded"
        default: nil
        }
        return ConversationItemLine(mark: .icon(.message), label: outcome == nil ? "Message received" : "Message",
            preview: "from \(name)", ended: outcome)
    }

    /// Why a sent agent message was not delivered, in plain words, for its card.
    static func sentFailureSentence(_ failure: String?) -> String? {
        guard let said = failure?.trimmingCharacters(in: .whitespacesAndNewlines), !said.isEmpty else { return nil }
        let isCode = said.range(of: #"^[a-z]+(?:_[a-z]+)+$"#, options: .regularExpression) != nil
        return notDeliveredSentence(isCode ? ConversationDelivery.refusalText(said) : said)
    }

    static func notDeliveredSentence(_ reason: String) -> String {
        let plain = reason.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: #"(?i)^(?:not delivered\b[\s·:.]*)+"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        guard !plain.isEmpty else { return "Not delivered. The agent did not receive it." }
        let sentence = plain.prefix(1).uppercased() + plain.dropFirst()
        return "Not delivered. \(sentence)\(sentence.last.map { ".!?".contains($0) } == true ? "" : ".")"
    }

    /// A decision on a Ticket proposal: "Sent back Wireframe · by Khushal".
    static func stepDecision(_ decision: ConversationBody.StepDecision, name: String) -> ConversationItemLine {
        let approved = decision.decision == "approve"
        return ConversationItemLine(mark: .icon(approved ? .check : .sendBack),
            label: (approved ? "Approved " : "Sent back ") + decision.fieldLabel, preview: "by \(name)")
    }

    /// A proposal this agent filed or decided: "Approved What Changes" and the Ticket's title.
    static func proposal(_ body: ConversationBody) -> ConversationItemLine {
        let mark: ConversationItemIconName = body.kind == "proposal_filed" ? .ticket : body.decision == "approve" ? .check : .sendBack
        return ConversationItemLine(mark: .icon(mark), label: body.text, preview: body.ticketTitle)
    }

    /// What a lens shows of a Worker step opener: Focus and Team, the decisions the server marks
    /// for Focus and no brief; Full, every decision and the brief.
    static func workerStep(_ opener: ConversationBody.WorkerStep, lens: ConversationLens)
        -> (decisions: [ConversationBody.StepDecision], brief: String?) {
        let brief = opener.brief.trimmingCharacters(in: .whitespacesAndNewlines)
        if lens != .full { return (opener.decisions.filter(\.inFocus), nil) }
        return (opener.decisions, brief.isEmpty && opener.briefAttachments.isEmpty ? nil : brief)
    }

    /// The Worker brief after an opener's decisions, folded behind one line.
    static func workerBrief(_ brief: String) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.panels), label: "Worker brief", preview: oneLine(brief))
    }

    static func panelsMessage(_ text: String) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.panels), label: "Panels system", preview: oneLine(text))
    }

    static func safetyCheck(_ body: ConversationBody) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.shieldX), label: "Safety check blocked", preview: body.toolName, previewLiteral: true)
    }

    static func modelNotice(_ text: String) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.model), label: "Model", preview: oneLine(text))
    }

    static func command(_ name: String?) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.command), label: "Command", preview: name, previewLiteral: true)
    }

    static func ticketCreated(_ title: String, deleted: Bool) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.ticket), label: deleted ? "Ticket deleted" : "Ticket created", preview: title)
    }

    /// A permission ask or a question: waiting, one row in the accent; settled, its record.
    static func ask(_ body: ConversationBody, current: Bool, activityUnknown: Bool, machine: String?) -> ConversationItemLine {
        let open = body.state == "live" && body.answerFate == nil
        // Only the request the server's status names waits; an older live row is a plain request.
        let waiting = open && current
        let permission = body.kind == "permission_ask"
        let questions = body.questions ?? []
        let preview = permission ? body.title : questions.isEmpty ? nil : questions.count == 1 ? questions[0].question : "\(questions.count) questions"
        let label: String
        if waiting { label = permission ? "Needs your permission" : "Needs your answer" }
        else if open { label = permission ? "Permission request" : "Question" }
        else if permission {
            let answered = permissionAnswerLabel(body.answeredOptionLabel)
            label = body.state == "dead" ? "Permission expired" : body.answeredByDangerousMode == true ? "\(answered) by Dangerous mode" : answered
        }
        else { label = body.state == "dead" ? "Question expired" : body.state == "failed" ? "Question failed" : "Question answered" }
        let ended: String? = if waiting { activityUnknown ? "Availability on \(machine ?? "the machine") unknown" : nil }
            else if body.answerFate == "saved" { "Not delivered yet" }
            else if body.answerFate == "unconfirmed" { "Not confirmed" }
            else { nil }
        return ConversationItemLine(mark: .icon(permission ? .shield : .question), status: waiting ? .waiting : .done,
                                    label: label, preview: preview, ended: ended)
    }

    /// What an answered permission ask says it was, from the chosen option's words.
    static func permissionAnswerLabel(_ answered: String?) -> String {
        guard let answered else { return "Permission answered" }
        switch answered.trimmingCharacters(in: .whitespaces).lowercased() {
        case "allow once", "allow": return "Permission allowed once"
        case "always allow", "allow always": return "Permission always allowed"
        case "deny", "reject", "reject once", "deny once": return "Permission denied"
        case "always deny", "reject always", "always reject": return "Permission always denied"
        default: return "Permission · \(answered)"
        }
    }

    /// What an ask's card says: the command a permission covered, or the answers given, and
    /// what became of an answer that has not reached the machine.
    static func askRecord(_ body: ConversationBody, machine: String?) -> String? {
        let machine = machine ?? "the machine"
        var lines: [String] = []
        if body.kind == "permission_ask", let detail = body.detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty { lines.append(detail) }
        if body.kind == "user_input" {
            if body.questions?.count ?? 0 > 1 { lines += body.questions!.map(\.question) }
            if let answers = body.answers?.flatMap(\.answers), !answers.isEmpty { lines.append(answers.joined(separator: ", ")) }
            if body.state == "failed" { lines.append(body.failureDetail ?? "The answer could not be delivered.") }
        }
        if body.state == "dead", body.deadReason == "no_ending_recorded" { lines.append("Expired — its turn stopped without an ending.") }
        if body.answerFate == "saved" { lines.append("Answer saved at home; delivery to \(machine) is pending.") }
        if body.answerFate == "unconfirmed" { lines.append("Answer was saved; application on \(machine) is unconfirmed.") }
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }

    /// The thread's own lines: a model change, a compaction, an agent-started turn, how a
    /// turn ended.
    static func statusLine(_ body: ConversationBody, turnDuration: Double?) -> ConversationStatusLine? {
        switch body.kind {
        case "model_changed":
            var parts = [body.model ?? "the backend's own model"]
            if let effort = body.reasoningEffort, !effort.isEmpty { parts.append(effort.prefix(1).uppercased() + effort.dropFirst()) }
            return .init(mark: .icon(.model), words: "Model changed to " + parts.joined(separator: " · "))
        case "context_compacted": return .init(mark: .icon(.compact), words: "Context compacted")
        case "agent_turn_started": return body.reason.map { .init(mark: .dot, words: $0) }
        case "turn_stopped": return .init(mark: .icon(.stop), words: "Stopped before it finished")
        case "turn_ended":
            if body.automaticCompactionResult == "not_compacted" { return .init(mark: nil, words: "context was not compacted") }
            if body.ending == "interrupted" {
                let seconds = Int(turnDuration ?? 0)
                return .init(mark: .icon(.stop), words: seconds > 0 ? "Stopped after " + ConversationItemPresentation.duration(seconds) : "Stopped before it finished")
            }
            return nil
        case "unsupported": return .init(mark: .icon(.info), words: body.title ?? ConversationItem.unsupportedText)
        default: return nil
        }
    }

    /// A failed turn: "This turn failed · <reason>", from the backend's own words.
    struct TurnFailure: Equatable {
        var reason: String
        var detail: String?
        var offersAnotherModel: Bool
    }
    static func turnFailure(_ errorSummary: String?) -> TurnFailure {
        let said = errorSummary?.trimmingCharacters(in: .whitespacesAndNewlines)
        let causes: [(String, String, Bool)] = [
            (#"(?i)rate[ _-]?limit|usage limit|quota|too many requests|\b429\b"#, "The model's rate limit was reached", true),
            (#"(?i)unauthori[sz]ed|authenticat|\b401\b|\bapi key\b|not signed in|sign[ -]?in"#, "The provider would not accept the sign-in", false),
            (#"(?i)disconnect|connection (?:reset|closed|refused|lost)|network|socket hang up|econnreset|timed out|timeout"#, "The connection to the model dropped", false),
            (#"(?i)exited with code|exited unexpectedly|crashed|was killed|\bsignal\b|sigkill|sigterm"#, "The agent's process exited", false),
        ]
        for (pattern, reason, model) in causes where (said ?? "").range(of: pattern, options: .regularExpression) != nil {
            var reason = reason
            if model, let when = rateLimitResets(said ?? "") { reason = "The model's rate limit was reached. It resets \(when)" }
            return TurnFailure(reason: reason, detail: said?.isEmpty == false ? said : nil, offersAnotherModel: model)
        }
        return TurnFailure(reason: "An error", detail: said?.isEmpty == false ? said : nil, offersAnotherModel: false)
    }
    private static func rateLimitResets(_ said: String) -> String? {
        guard let expression = try? NSRegularExpression(pattern: #"(?i)\bresets? ((?:in|at) [^()\n;,]+?)\s*(?:\)|$|[;,\n]|\.\s)"#),
              let match = expression.firstMatch(in: said, range: NSRange(said.startIndex..., in: said)),
              let range = Range(match.range(at: 1), in: said) else { return nil }
        return said[range].trimmingCharacters(in: .whitespaces)
    }

    /// The turn's head: running, waiting on the person, unknown, or how long it worked.
    static func turnHead(settled: Bool, durationSeconds: Double?, activityUnknown: Bool, waitingFor: String?) -> ConversationStatusLine {
        if settled {
            let seconds = Int(durationSeconds ?? 0)
            return .init(mark: .icon(.check), words: seconds > 0 ? "Worked for " + ConversationItemPresentation.duration(seconds) : "Worked")
        }
        if activityUnknown { return .init(mark: nil, words: "Current activity is unknown") }
        if let waitingFor { return .init(mark: .waiting, words: waitingFor) }
        return .init(mark: .ring, words: "Working")
    }

    static func earlierMessages(_ count: Int) -> String {
        count <= 0 ? "" : "\(count) earlier message\(count == 1 ? "" : "s")"
    }

    /// An own message's note, said under its bubble. A message that did not go out reads
    /// "Not delivered · <reason>"; its reason is said after the dot with a capital, as on the web.
    static func undeliveredLine(_ note: String) -> (failed: Bool, words: String) {
        guard let range = note.range(of: #"^Not (?:delivered|sent)(?:\s*·\s*)?"#, options: .regularExpression) else { return (false, note) }
        let reason = note[range.upperBound...].trimmingCharacters(in: .whitespaces)
        let head = note.hasPrefix("Not sent") ? "Not sent" : "Not delivered"
        return (true, reason.isEmpty ? head : "\(head) · " + reason.prefix(1).uppercased() + reason.dropFirst())
    }
    static func offersAnotherModel(reason: String?, note: String) -> Bool {
        if let reason { return reason == "model_resolution_failed" || reason == "backend_did_not_start" }
        let lowered = note.lowercased()
        return ["model_resolution_failed", "backend_did_not_start"].contains { lowered.contains(ConversationDelivery.refusalText($0).lowercased()) }
    }
}
