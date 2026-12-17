import Foundation

/// What kind of work a tool call did, read from the call alone. The same rule as the web
/// and the server (web/src/lib/conversation/toolRunKind.ts), so a step and a run of steps
/// say the same words on the phone.
enum ConversationToolKind: String, CaseIterable, Sendable {
    case read, edit, delete, move, search, execute, think, todo, fetch, switchMode = "switch_mode", other

    /// Read from what the backend calls the tool: a protocol kind or the tool's own name.
    init(named toolKind: String) {
        let named = toolKind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let exact = ConversationToolKind(rawValue: named) { self = exact; return }
        for (kind, hints) in Self.nameHints where hints.contains(where: { named.contains($0) }) { self = kind; return }
        self = .other
    }
    private static let nameHints: [(ConversationToolKind, [String])] = [
        (.todo, ["todo"]),
        (.execute, ["bash", "shell", "exec", "command", "terminal", "process"]),
        (.search, ["search", "grep", "glob", "find", "list", "ls"]),
        (.fetch, ["fetch", "http", "curl", "download", "web"]),
        (.edit, ["edit", "write", "patch", "apply", "update", "create", "notebook"]),
        (.read, ["read", "view", "open", "cat"]),
        (.delete, ["delete", "remove", "trash"]),
        (.move, ["move", "rename"]),
        (.think, ["think", "plan", "task", "reason"]),
    ]

    /// The design's item icon for this kind, or this kind's own 24-point glyph.
    var mark: ConversationItemMark {
        switch self {
        case .read: .icon(.read)
        case .search: .icon(.search)
        case .execute: .icon(.exec)
        case .edit: .icon(.edit)
        default: .glyph(self)
        }
    }

    var glyphPaths: [String] {
        switch self {
        case .read: ["M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z", "M14 3v5h5"]
        case .edit: ["M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"]
        case .delete: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13", "M10 11v6", "M14 11v6"]
        case .move: ["M5 12h14", "m13 6 6 6-6 6"]
        case .search: ["M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14", "m21 21-4.3-4.3"]
        case .execute: ["m5 7 5 5-5 5", "M13 17h6"]
        case .think: ["M12 3a5 5 0 0 0-3 9c.6.5 1 1.2 1 2v1h4v-1c0-.8.4-1.5 1-2a5 5 0 0 0-3-9z", "M10 20h4"]
        case .todo: ["m4 6.5 1.5 1.5L8.5 5", "M12 6.5h8", "m4 13.5 1.5 1.5 3-3", "M12 13.5h8", "M5 20h.01", "M12 20h8"]
        case .fetch: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18", "M3 12h18", "M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"]
        case .switchMode: ["M4 9h13", "m14 6 3 3-3 3", "M20 15H7", "m10 12-3 3 3 3"]
        case .other: ["M6 12h.01", "M12 12h.01", "M18 12h.01"]
        }
    }
}

/// The fields of a tool call that say what it did and how it ended.
struct ConversationToolCall: Equatable, Sendable {
    var title: String
    var toolKind: String
    var detail: String?
    var startedDetail: String?
    var cappedDetailSequence: Int?
    var status: String
    var launchesSubagent = false

    init(_ body: ConversationBody) {
        title = body.title ?? "Tool call"
        toolKind = body.toolKind ?? ""
        detail = body.detail
        startedDetail = body.startedDetail
        cappedDetailSequence = body.cappedDetailSequence
        status = body.status ?? "running"
        launchesSubagent = body.launchesSubagent == true
    }
}

/// One tool call as one item: its icon, label, preview and ending.
struct ConversationToolLine: Equatable, Sendable {
    var mark: ConversationItemMark
    var kind: ConversationToolKind
    var label: String
    var preview: String?
    /// The whole subject when the preview shortened it, such as a full path.
    var previewInFull: String?
    var previewIsLiteral: Bool
    /// "Failed", "No matches", "2 matches", or nil.
    var ended: String?
    var running: Bool
    var subagent: Bool
    /// What the row opens onto, when that is not the call's own output (a to-do list).
    var ownDetail: String??
}

enum ConversationToolPresentation {
    static let subagentLabel = "Subagent"
    private static let phrases: [ConversationToolKind: String] = [
        .read: "Read", .edit: "Edited", .delete: "Deleted", .move: "Moved", .search: "Searched for",
        .execute: "Ran", .fetch: "Fetched", .switchMode: "Switched mode",
    ]
    private static let subjectArgumentNames = ["command", "file_path", "notebook_path", "pattern", "url", "query", "subject", "description"]
    private static let kindWords: Set<String> = ["read", "write", "edit", "delete", "move", "search", "grep", "glob", "execute", "terminal", "command", "shell", "bash", "fetch"]
    private static let literalKinds: Set<ConversationToolKind> = [.read, .edit, .delete, .move, .search, .execute, .fetch]
    private static let summaryLimit = 80
    private static let runningVerbs = [
        "Ran": "Running", "Read": "Reading", "Edited": "Editing", "Created": "Creating", "Wrote": "Writing",
        "Deleted": "Deleting", "Moved": "Moving", "Searched": "Searching", "Listed": "Listing", "Fetched": "Fetching",
        "Switched": "Switching", "Updated": "Updating", "Presented": "Presenting", "Used": "Using",
    ]

    static func line(_ call: ConversationToolCall) -> ConversationToolLine {
        let line = toolCallLine(call)
        let noMatches = searchFoundNothing(call)
        let kind = ConversationToolKind(named: namedTool(call))
        let subagent = call.launchesSubagent || line.title == subagentLabel
        let title = subagent ? subagentLabel : call.status == "running" ? presentTense(line.title) : line.title
        let ended: String? = call.status == "failed" && !noMatches ? "Failed" : noMatches ? "No matches" : searchCount(line, call)
        return ConversationToolLine(mark: subagent ? .icon(.agent) : kind.mark, kind: kind, label: title, preview: line.summary,
            previewInFull: line.summaryInFull, previewIsLiteral: line.summary != nil && line.literal, ended: ended, running: call.status == "running",
            subagent: subagent, ownDetail: line.detail)
    }

    /// A run of tool calls as one sentence: "Read 1 file, searched 1 time, ran 1 command".
    /// `counted` is the server's count of a closed run's calls by kind.
    static func runSentence(calls: [ConversationToolCall], total: Int, counted: ConversationItem.CallSummary?) -> (sentence: String, failed: Int, kind: ConversationToolKind, counted: Bool) {
        let callCount = max(total, calls.count)
        let atHand = count(calls)
        let countedTotal = counted?.kinds.reduce(0) { $0 + $1.count } ?? -1
        let whole: (kinds: [(ConversationToolKind, Int)], failed: Int)? =
            !calls.isEmpty && calls.count >= callCount ? atHand
            : counted.map { summary in (summary.kinds.map { (ConversationToolKind(named: $0.kind), $0.count) }, summary.failedCount) }
                .flatMap { countedTotal == callCount ? $0 : nil }
        let (kinds, atHandFailed) = whole ?? atHand
        // A count that no longer covers every call (a live run moved on) still names its failures,
        // and failures only grow, so the line keeps them.
        let failed = whole == nil ? max(atHandFailed, counted?.failedCount ?? 0) : atHandFailed
        let busiest = kinds.max { $0.1 < $1.1 }?.0 ?? .other
        guard let whole else { return ("\(callCount) tool \(callCount == 1 ? "call" : "calls")", failed, busiest, false) }
        var shown: [String] = []
        var unnamed = 0
        for (kind, n) in whole.kinds {
            if let phrase = runPhrase(kind, n), shown.count < 3 { shown.append(phrase) } else { unnamed += n }
        }
        if unnamed > 0 {
            shown.append(shown.isEmpty ? "used \(unnamed) \(unnamed == 1 ? "tool" : "tools")" : "\(unnamed) other \(unnamed == 1 ? "step" : "steps")")
        }
        let joined = shown.joined(separator: ", ")
        return (joined.prefix(1).uppercased() + joined.dropFirst(), failed, busiest, true)
    }

    private static func runPhrase(_ kind: ConversationToolKind, _ n: Int) -> String? {
        func plural(_ one: String, _ many: String) -> String { n == 1 ? one : many }
        switch kind {
        case .execute: return "ran \(n) \(plural("command", "commands"))"
        case .read: return "read \(n) \(plural("file", "files"))"
        case .edit: return "edited \(n) \(plural("file", "files"))"
        case .delete: return "deleted \(n) \(plural("file", "files"))"
        case .move: return "moved \(n) \(plural("file", "files"))"
        case .search: return "searched \(n) \(plural("time", "times"))"
        case .fetch: return "fetched \(n) \(plural("page", "pages"))"
        case .todo: return "updated to-dos"
        default: return nil
        }
    }

    private static func count(_ calls: [ConversationToolCall]) -> (kinds: [(ConversationToolKind, Int)], failed: Int) {
        var order: [ConversationToolKind] = []
        var counts: [ConversationToolKind: Int] = [:]
        var failed = 0
        for call in calls {
            let kind = ConversationToolKind(named: namedTool(call))
            if counts[kind] == nil { order.append(kind) }
            counts[kind, default: 0] += 1
            if call.status == "failed" && !searchFoundNothing(call) { failed += 1 }
        }
        return (order.map { ($0, counts[$0] ?? 0) }, failed)
    }

    static func presentTense(_ sentence: String) -> String {
        guard let space = sentence.firstIndex(where: { $0 == " " || $0 == "\n" }) else { return runningVerbs[sentence] ?? sentence }
        let verb = String(sentence[..<space])
        guard let running = runningVerbs[verb] else { return sentence }
        return running + sentence[space...]
    }

    // MARK: The line

    private struct Line { var title: String; var summary: String?; var summaryInFull: String? = nil; var literal = false; var detail: String?? = nil }

    private static func toolCallLine(_ call: ConversationToolCall) -> Line {
        let wholeDetail = call.cappedDetailSequence == nil ? call.detail : nil
        if let known = knownToolLine(call, wholeDetail: wholeDetail) { return known }
        let tool = namedTool(call)
        let written = withoutTheKindItStated(commandWithoutShellInvocation(call.title.trimmed), toolKind: tool)
        let titleNamesTheTool = call.title.trimmed.lowercased() == tool.trimmed.lowercased()
        let kind = ConversationToolKind(named: tool)
        let phrase = phrases[kind]
        let spoken = identifyingFact(call.startedDetail, wholeDetail) ?? (titleNamesTheTool ? spokenDetail(call.startedDetail, wholeDetail) : written)
        let subject = spoken.map(commandWithoutShellInvocation)
        let title = phrase != nil && subject != nil ? phrase! : written
        guard let subject, !addsNothing(subject, to: title) else { return Line(title: title, summary: nil) }
        return subjectLine(title, subject, kind)
    }

    private static func subjectLine(_ title: String, _ subject: String, _ kind: ConversationToolKind, literal: Bool? = nil) -> Line {
        let whole = subject.trimmed
        var compact = whole
        if [.read, .edit, .delete, .move].contains(kind) { compact = pathTail(whole) }
        else if kind == .fetch { compact = whole.replacingOccurrences(of: #"^https?://(?:www\.)?"#, with: "", options: [.regularExpression, .caseInsensitive]) }
        let summary = shortened(compact)
        return Line(title: title, summary: summary, summaryInFull: summary == whole ? nil : whole, literal: literal ?? literalKinds.contains(kind))
    }

    private static func knownToolLine(_ call: ConversationToolCall, wholeDetail: String?) -> Line? {
        let title = call.title.trimmed
        if ConversationToolKind(named: call.toolKind) == .edit, callArguments(call.startedDetail ?? "") == nil,
           let named = title.firstMatch(ToolPattern.change)?[1] {
            return fileChangeLine(call, named: named)
        }
        let given = callArguments((call.startedDetail ?? "").trimmed)
        func named(_ key: String) -> String? {
            guard let value = given?[key] as? String, !value.trimmed.isEmpty else { return nil }
            return firstLine(value)
        }
        switch namedTool(call).trimmed.lowercased() {
        case "todowrite": return todoLine(call.startedDetail)
        case "write":
            guard let path = named("file_path") else { return nil }
            let created = (wholeDetail?.trimmed ?? "").range(of: "^File created successfully", options: [.regularExpression, .caseInsensitive]) != nil
            return subjectLine(created ? "Created" : "Wrote", path, .edit)
        case "glob", "ls":
            guard let pattern = named("pattern") ?? named("path") else { return nil }
            return subjectLine("Listed files", pattern, .search)
        case "websearch":
            guard let query = named("query") else { return nil }
            return subjectLine("Searched the web for", query, .search, literal: false)
        case "task", "agent":
            return Line(title: subagentLabel, summary: named("description").map(shortened))
        case "exitplanmode":
            return Line(title: "Presented a plan", summary: nil)
        default: break
        }
        if let mcp = title.firstMatch(ToolPattern.mcpTool) {
            return Line(title: "Used", summary: shortened("\(mcp[1]) · \(mcp[2])"), literal: true)
        }
        return nil
    }

    private static func fileChangeLine(_ call: ConversationToolCall, named: String) -> Line {
        let changes = (call.startedDetail ?? call.detail ?? "").split(separator: "\n").compactMap { line -> (kind: String, path: String)? in
            guard let match = line.trimmed.firstMatch(ToolPattern.patchLine) else { return nil }
            return (match[1], match[2])
        }
        let kinds = Set(changes.map(\.kind))
        let verb = kinds == ["add"] ? "Created" : kinds == ["delete"] ? "Deleted" : "Edited"
        guard let count = named.firstMatch(ToolPattern.fileCount)?[1] else { return subjectLine(verb, named, .edit) }
        let names = changes.map { $0.path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? $0.path }
        return Line(title: "\(verb) \(count) files", summary: names.isEmpty ? nil : shortened(names.joined(separator: ", ")),
                    summaryInFull: names.isEmpty ? nil : changes.map(\.path).joined(separator: ", "), literal: true)
    }

    private static func todoLine(_ started: String?) -> Line {
        let todos = (started.flatMap { callArguments($0.trimmed) }?["todos"] as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
        let entries = todos.compactMap { todo -> (content: String, status: String, active: String?)? in
            guard let content = todo["content"] as? String else { return nil }
            return (content, todo["status"] as? String ?? "pending", todo["activeForm"] as? String)
        }
        guard !entries.isEmpty else { return Line(title: "Updated to-dos", summary: nil, detail: .some(nil)) }
        let done = entries.filter { $0.status == "completed" }.count
        let counted = "\(done) of \(entries.count) done"
        let current = entries.first { $0.status == "in_progress" }
        let marks = ["completed": "✓", "in_progress": "→", "pending": "○"]
        return Line(title: "Updated to-dos", summary: shortened(current.map { "\(counted) · \($0.active ?? $0.content)" } ?? counted),
                    detail: .some(entries.map { "\(marks[$0.status] ?? "○") \($0.content)" }.joined(separator: "\n")))
    }

    private static func searchCount(_ line: Line, _ call: ConversationToolCall) -> String? {
        guard line.title.hasPrefix("Searched for"), call.status == "completed", call.cappedDetailSequence == nil else { return nil }
        let lines = (call.detail ?? "").split(separator: "\n", omittingEmptySubsequences: false).map { $0.trimmed }.filter { !$0.isEmpty && $0 != "--" }
        guard let first = lines.first else { return nil }
        if let found = first.firstMatch(ToolPattern.found) { return "\(found[1]) \(found[2])" }
        return "\(lines.count) \(lines.count == 1 ? "match" : "matches")"
    }

    // MARK: Reading the call

    static func namedTool(_ call: ConversationToolCall) -> String {
        let title = call.title.trimmed
        if title.lowercased() == call.toolKind.trimmed.lowercased() { return call.toolKind }
        let started = (call.startedDetail ?? "").trimmed
        return title.firstMatch(ToolPattern.toolName) != nil && callArguments(started) != nil ? title : call.toolKind
    }

    static func searchFoundNothing(_ call: ConversationToolCall) -> Bool {
        guard call.status == "failed", ConversationToolKind(named: namedTool(call)) == .execute, call.cappedDetailSequence == nil else { return false }
        let output = (call.detail ?? "").trimmed
        if !output.isEmpty, output != (call.startedDetail ?? "").trimmed, output.firstMatch(ToolPattern.exitOne) == nil { return false }
        let command = (callArguments((call.startedDetail ?? "").trimmed)?["command"] as? String) ?? call.title
        let last = lastStep(commandWithoutShellInvocation(command.trimmed)).split(whereSeparator: \.isWhitespace).map(String.init)
        let program = last.first == "git" && last.dropFirst().first == "grep" ? "grep" : last.first ?? ""
        return program.firstMatch(ToolPattern.searchProgram) != nil
    }

    static func lastStep(_ command: String) -> String {
        let characters = Array(command)
        var quote: Character?
        var from = 0
        var at = 0
        while at < characters.count {
            let c = characters[at]
            if let open = quote {
                if c == "\\" && open == "\"" { at += 1 } else if c == open { quote = nil }
            } else if c == "\\" { at += 1 }
            else if c == "\"" || c == "'" { quote = c }
            else if c == ";" || c == "|" || (c == "&" && at + 1 < characters.count && characters[at + 1] == "&") {
                if at + 1 < characters.count, characters[at + 1] == c { at += 1 }
                from = at + 1
            }
            at += 1
        }
        return String(characters[min(from, characters.count)...]).trimmed
    }

    static func commandWithoutShellInvocation(_ text: String) -> String {
        let trimmed = text.trimmed
        for pattern in ToolPattern.shellWrappers {
            if let wrapped = trimmed.firstMatch(pattern) { return unquoted(wrapped[1].trimmed) }
        }
        return text
    }

    static func unquoted(_ text: String) -> String {
        guard let quote = text.first, quote == "\"" || quote == "'" else { return text }
        if text.hasSuffix("…"), !text.dropFirst().contains(quote) { return String(text.dropFirst()) }
        guard text.count >= 2, text.last == quote else { return text }
        let inside = String(text.dropFirst().dropLast())
        return quote == "\"" ? inside.replacingOccurrences(of: #"\\(["\\])"#, with: "$1", options: .regularExpression) : inside
    }

    static func callArguments(_ trimmed: String) -> [String: Any]? {
        guard trimmed.hasPrefix("{"), let data = trimmed.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func identifyingFact(_ started: String?, _ detail: String?) -> String? {
        for written in [started, detail] {
            guard let trimmed = written?.trimmed, !trimmed.isEmpty, let given = callArguments(trimmed) else { continue }
            for name in subjectArgumentNames {
                if let value = given[name] as? String, !firstLine(value).isEmpty { return firstLine(value) }
            }
        }
        return nil
    }

    private static func spokenDetail(_ started: String?, _ detail: String?) -> String? {
        for written in [started, detail] {
            guard let trimmed = written?.trimmed, !trimmed.isEmpty, !trimmed.contains("\n"), callArguments(trimmed) == nil else { continue }
            return trimmed
        }
        return nil
    }

    private static func withoutTheKindItStated(_ text: String, toolKind: String) -> String {
        guard let stated = text.firstMatch(ToolPattern.statedField) else { return text }
        let front = stated[1].lowercased()
        let kinds: Set<String> = [toolKind.trimmed.lowercased(), ConversationToolKind(named: toolKind).rawValue]
        return kinds.contains(front) || kindWords.contains(front) ? stated[2].trimmed : text
    }

    private static func firstLine(_ text: String) -> String {
        (text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? text).trimmed
    }

    private static func shortened(_ text: String) -> String {
        guard text.count > summaryLimit else { return text }
        return String(text.prefix(summaryLimit - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    private static func pathTail(_ path: String) -> String {
        guard path.firstMatch(ToolPattern.whitespace) == nil, path.firstMatch(ToolPattern.absolutePath) != nil else { return path }
        let segments = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init)
        guard segments.count > 3 else { return path }
        return "…/" + segments.suffix(2).joined(separator: "/")
    }

    private static func words(_ text: String) -> [String] {
        text.lowercased().matches(ToolPattern.word)
    }

    private static func addsNothing(_ said: String, to within: String) -> Bool {
        let sought = words(said), already = words(within)
        if sought.isEmpty { return true }
        guard sought.count <= already.count else { return false }
        for from in 0...(already.count - sought.count) where Array(already[from..<(from + sought.count)]) == sought { return true }
        return false
    }
}

extension StringProtocol {
    fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// The patterns the tool line reads, compiled once. NSRegularExpression is immutable and
/// safe to share across threads.
private enum ToolPattern {
    static let change = compiled(#"^Change (.+)$"#)
    static let mcpTool = compiled(#"^mcp__(.+?)__(.+)$"#)
    static let patchLine = compiled(#"^(add|update|delete|move)\s+(.+)$"#)
    static let fileCount = compiled(#"^(\d+) files$"#)
    static let found = compiled(#"^Found (\d+) (\w+)"#)
    static let toolName = compiled(#"^[A-Za-z][\w-]*$"#)
    static let exitOne = compiled(#"^(?:Error: )?Exit code 1$"#)
    static let searchProgram = compiled(#"^(?:\S*/)?(?:rg|grep|egrep|fgrep|ag|ack)$"#)
    static let statedField = compiled(#"^([\p{L}_]+)\s*:\s*(\S[\s\S]*)$"#)
    static let whitespace = compiled(#"\s"#)
    static let absolutePath = compiled(#"^(?:/|~/|[A-Za-z]:[\\/])"#)
    static let word = compiled(#"[\p{L}\p{N}]+"#)
    static let shellWrappers = [#"^(?:\S*/)?(?:bash|sh|zsh)\s+-[a-z]*c\s+([\s\S]+)$"#, #"(?i)^(?:\S*[/\\])?cmd(?:\.exe)?\s+/c\s+([\s\S]+)$"#,
                                                      #"(?i)^(?:\S*[/\\])?pwsh(?:\.exe)?\s+-(?:command|c)\s+([\s\S]+)$"#].map(compiled)

    private static func compiled(_ pattern: String) -> NSRegularExpression {
        // The patterns are fixed text, so a pattern that does not compile is a programming error.
        try! NSRegularExpression(pattern: pattern)
    }
}

extension String {
    /// The groups of the first match of `expression`, the whole match first.
    fileprivate func firstMatch(_ expression: NSRegularExpression) -> [String]? {
        guard let match = expression.firstMatch(in: self, range: NSRange(startIndex..., in: self)) else { return nil }
        return (0..<match.numberOfRanges).map { index in
            Range(match.range(at: index), in: self).map { String(self[$0]) } ?? ""
        }
    }
    fileprivate func matches(_ expression: NSRegularExpression) -> [String] {
        return expression.matches(in: self, range: NSRange(startIndex..., in: self)).compactMap { Range($0.range, in: self).map { String(self[$0]) } }
    }
}

/// One tool line per call, kept by the row: a redraw, such as another row's progress, reads
/// the stored line instead of presenting the call again.
@MainActor final class ConversationToolLineMemo {
    private var call: ConversationToolCall?
    private var presented: ConversationToolLine?

    func line(_ next: ConversationToolCall) -> ConversationToolLine {
        if next == call, let presented { return presented }
        let line = ConversationToolPresentation.line(next)
        call = next; presented = line
        return line
    }
}

/// A run's last counted line, kept by the row: while the server's count catches up with the
/// calls (a run that just ended, a count that lags a live run), the row keeps saying what the
/// run did instead of falling back to "N tool calls".
@MainActor final class ConversationRunLineMemo {
    typealias Run = (sentence: String, failed: Int, kind: ConversationToolKind, counted: Bool)
    private var lastCounted: Run?

    func line(_ run: Run) -> Run {
        if run.counted { lastCounted = run; return run }
        guard let lastCounted else { return run }
        return (lastCounted.sentence, max(run.failed, lastCounted.failed), lastCounted.kind, false)
    }
}
