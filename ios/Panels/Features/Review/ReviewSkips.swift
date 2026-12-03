import Foundation

/// The owner's skipped cards, as web/src/lib/review/skips.ts keeps them. The server holds one
/// list that the web, the desktop and the phone share (`/api/review-skips`), so a skip here
/// skips the same card everywhere. Panels has one owner per server, so a list belongs to a
/// server and to no one else. The phone keeps the server's last list and the skips it has not
/// sent yet.
///
/// Each entry is one Ticket or one conversation, and it remembers the parts that were waiting
/// when its cards were skipped. The phone skips per card: a card is skipped while the marks
/// cover its own part. A skip ends when the card shows a part that is newer or new. It never
/// ends because a part is gone: an answered message or a decided proposal makes an entry
/// smaller, not new.
struct ReviewSkipMarks: Codable, Equatable, Sendable {
    struct Proposal: Codable, Equatable, Sendable {
        /// The card's identity: its Ticket, field, time and revision.
        let identity: String
        let waitingSince: Double
        let revision: Int
        func later(than other: Proposal) -> Bool {
            waitingSince > other.waitingSince || (waitingSince == other.waitingSince && revision > other.revision)
        }
    }
    /// The newest message to the owner in a conversation; nil when the view gives no sequence.
    struct Message: Codable, Equatable, Sendable { let sequence: Int? }

    var proposal: Proposal?
    var messages: [String: Message] = [:]
    /// When the ask in each conversation was raised.
    var asks: [String: Double] = [:]

    /// The part of one card.
    init(_ item: ReviewItem) {
        switch item.reviewItemType {
        case "message": messages[item.conversationId ?? ""] = Message(sequence: item.latestOwnerMessageSequence)
        case "ask": asks[item.conversationId ?? ""] = item.waitingSince
        default: proposal = Proposal(identity: item.id, waitingSince: item.waitingSince, revision: item.proposalRevision ?? 0)
        }
    }
    init(proposal: Proposal? = nil, messages: [String: Message] = [:], asks: [String: Double] = [:]) {
        self.proposal = proposal; self.messages = messages; self.asks = asks
    }
    /// A part missing from a stored entry reads as none.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        proposal = try c.decodeIfPresent(Proposal.self, forKey: .proposal)
        messages = try c.decodeIfPresent([String: Message].self, forKey: .messages) ?? [:]
        asks = try c.decodeIfPresent([String: Double].self, forKey: .asks) ?? [:]
    }

    private static func later(_ left: Int?, _ right: Int?) -> Bool {
        guard let left else { return false }
        return right.map { left > $0 } ?? true
    }

    /// The marks hold this card's part, and the card shows nothing newer.
    func covers(_ item: ReviewItem) -> Bool {
        let part = ReviewSkipMarks(item)
        if let now = part.proposal {
            guard let held = proposal else { return false }
            return now.identity == held.identity || !now.later(than: held)
        }
        if let (conversation, now) = part.messages.first {
            guard let held = messages[conversation] else { return false }
            return !Self.later(now.sequence, held.sequence)
        }
        if let (conversation, raised) = part.asks.first {
            guard let held = asks[conversation] else { return false }
            return raised <= held
        }
        return false
    }

    /// The newer of each part. A skip made from an older view cannot make a newer one older.
    /// Two proposals at the same place keep the larger identity, so the order of arrival does
    /// not matter. The server merges the same way (server/review_skips/logic/marks.ts).
    func merged(_ other: ReviewSkipMarks) -> ReviewSkipMarks {
        var next = self
        for (conversation, message) in other.messages {
            if let held = next.messages[conversation], !Self.later(message.sequence, held.sequence) { continue }
            next.messages[conversation] = message
        }
        for (conversation, raised) in other.asks { next.asks[conversation] = max(raised, next.asks[conversation] ?? raised) }
        if let theirs = other.proposal, next.proposal.map({ theirs.later(than: $0) || (!$0.later(than: theirs) && theirs.identity > $0.identity) }) ?? true {
            next.proposal = theirs
        }
        return next
    }

    /// The marks as the server reads and writes them: a proposal's place is its `order`,
    /// [waiting since, revision], and a message is its bare sequence.
    struct Wire: Codable, Sendable {
        struct Proposal: Codable, Sendable { let identity: String; let order: [Double] }
        var proposal: Proposal?
        var messages: [String: Int?]
        var asks: [String: Double]
        private enum CodingKeys: String, CodingKey { case proposal, messages, asks }

        init(_ marks: ReviewSkipMarks) {
            proposal = marks.proposal.map { Proposal(identity: $0.identity, order: [$0.waitingSince, Double($0.revision)]) }
            messages = marks.messages.mapValues(\.sequence)
            asks = marks.asks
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
        /// The phone's marks, or nil when the proposal's place does not read.
        var marks: ReviewSkipMarks? {
            var held: ReviewSkipMarks.Proposal?
            if let proposal {
                guard proposal.order.count == 2, proposal.order[0].isFinite, let revision = Int(exactly: proposal.order[1]) else { return nil }
                held = ReviewSkipMarks.Proposal(identity: proposal.identity, waitingSince: proposal.order[0], revision: revision)
            }
            return ReviewSkipMarks(proposal: held, messages: messages.mapValues { Message(sequence: $0) }, asks: asks)
        }
    }
}

struct ReviewSkipList: Equatable, Sendable {
    struct Entry: Codable, Equatable, Sendable {
        var marks: ReviewSkipMarks
        /// When the entry was last skipped.
        var at: Double
        /// Every card of the entry was skipped then. It says whether the entry counts as
        /// skipped while the phone has not loaded it.
        var whole: Bool

        /// Two skips of one entry, as the server merges them: the marks merge, the time is the
        /// later one, and `whole` comes from the later skip, or from either on a tie.
        func merged(_ other: Entry) -> Entry {
            Entry(marks: marks.merged(other.marks), at: max(at, other.at),
                  whole: at == other.at ? whole || other.whole : (at > other.at ? whole : other.whole))
        }
    }
    /// The most skips the server keeps, and the most one write sends.
    static let limit = 500
    static let storedVersion = 1

    private(set) var entries: [RecordKey: Entry] = [:]
    init(_ entries: [RecordKey: Entry] = [:]) { self.entries = entries }
    var isEmpty: Bool { entries.isEmpty }
    var keys: [RecordKey] { entries.keys.sorted { ($0.kind, $0.id) < ($1.kind, $1.id) } }

    func isSkipped(_ item: ReviewItem) -> Bool { entries[item.historyKey]?.marks.covers(item) ?? false }

    /// Adds the card's part to its entry. `whole` says that every card of the entry is now skipped.
    func skipping(_ item: ReviewItem, at: Double, whole: Bool) -> ReviewSkipList {
        var next = self
        let marks = ReviewSkipMarks(item)
        next.entries[item.historyKey] = Entry(marks: entries[item.historyKey]?.marks.merged(marks) ?? marks, at: at, whole: whole)
        return next
    }

    /// The entries the server is told are skipped. An entry whose cards the phone knows is
    /// skipped when every one of them is. An entry it does not know counts as it was skipped.
    func applyingKeys(known: [RecordKey: [ReviewItem]]) -> [RecordKey] {
        keys.filter { key in
            guard let cards = known[key], !cards.isEmpty else { return entries[key]!.whole }
            return cards.allSatisfy { entries[key]!.marks.covers($0) }
        }
    }

    /// Both lists, each entry merged as the server merges it.
    func merging(_ other: ReviewSkipList) -> ReviewSkipList {
        var next = self
        for (key, entry) in other.entries { next.entries[key] = entries[key]?.merged(entry) ?? entry }
        return next
    }

    /// Keeps `limit` skips. The entries the phone has not seen go first, the oldest first, because they may be gone.
    func limited(seen: Set<RecordKey>, to limit: Int = Self.limit) -> ReviewSkipList {
        guard entries.count > limit else { return self }
        let ranked = entries.sorted { left, right in
            let (a, b) = (seen.contains(left.key), seen.contains(right.key))
            return a != b ? a : left.value.at > right.value.at
        }
        return ReviewSkipList(Dictionary(uniqueKeysWithValues: ranked.prefix(limit).map { ($0.key, $0.value) }))
    }

    // The list an earlier build kept on the phone only. It is read once, to send it.
    private struct Row: Decodable { let kind: String; let id: String; let entry: Entry }
    /// One stored row, or nil when it does not read: a bad row costs only itself.
    private struct StoredRow: Decodable {
        let row: Row?
        init(from decoder: Decoder) throws { row = try? Row(from: decoder) }
    }
    private struct StoredList: Decodable { let version: Int; let entries: [StoredRow]? }
    /// The stored list. A row that does not read is dropped, the others are kept. Anything
    /// that is not a list reads as no skips. `newer` says a later build wrote it, so this build
    /// leaves it alone.
    static func read(_ data: Data?) -> (list: ReviewSkipList, newer: Bool) {
        guard let data, let stored = try? JSONDecoder().decode(StoredList.self, from: data) else { return (ReviewSkipList(), false) }
        guard stored.version == storedVersion else { return (ReviewSkipList(), stored.version > storedVersion) }
        var entries: [RecordKey: Entry] = [:]
        for row in (stored.entries ?? []).compactMap(\.row) where (row.kind == "ticket" || row.kind == "conversation") && row.entry.at.isFinite {
            entries[RecordKey(kind: row.kind, id: row.id)] = row.entry
        }
        return (ReviewSkipList(entries).limited(seen: []), false)
    }
}

/// The list as the server reads and writes it (`{"entries": [...]}`), with times in
/// milliseconds. An entry that does not read costs only itself.
extension ReviewSkipList: Codable {
    private struct WireEntry: Codable {
        let kind: String
        let id: String
        let marks: ReviewSkipMarks.Wire
        let at: Double
        let whole: Bool
    }
    private struct WireRow: Decodable {
        let entry: WireEntry?
        init(from decoder: Decoder) throws { entry = try? WireEntry(from: decoder) }
    }
    private enum CodingKeys: String, CodingKey { case entries }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var entries: [RecordKey: Entry] = [:]
        for row in try c.decode([WireRow].self, forKey: .entries).compactMap(\.entry)
        where (row.kind == "ticket" || row.kind == "conversation") && row.at.isFinite {
            guard let marks = row.marks.marks else { continue }
            entries[RecordKey(kind: row.kind, id: row.id)] = Entry(marks: marks, at: row.at / 1000, whole: row.whole)
        }
        self.init(entries)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        let rows = keys.map { key in
            let entry = entries[key]!
            return WireEntry(kind: key.kind, id: key.id, marks: ReviewSkipMarks.Wire(entry.marks), at: (entry.at * 1000).rounded(.down), whole: entry.whole)
        }
        try c.encode(rows, forKey: .entries)
    }
}

enum ReviewSkipResources {
    /// The server's list. The change signal reads it again, so another device's skip arrives here.
    static let list = ResourceRegistration<ReviewSkipList>(key: "/api/review-skips", decode: { try JSONDecoder().decode(ReviewSkipList.self, from: $0) })
}

/// The skips of one server installation on this phone: the server's last list, and the skips
/// not sent yet. Those wait in the phone's store, so they survive a relaunch and a lost network,
/// and go out with the next send. A skip never removes an entry: the server does.
@MainActor final class ReviewSkipStore {
    /// Skips nobody has touched for this long belong to a server that is gone.
    static let abandonedAfter: TimeInterval = 30 * 24 * 60 * 60
    /// The list an earlier build kept on the phone only. Its first open here sends all of it.
    static let kind = "review_skips"
    /// The skips not sent yet.
    static let pendingKind = "review_skips_pending"
    /// Sends skips. The answer is the server's whole list after the merge.
    typealias Send = @MainActor (ReviewSkipList) async throws -> ReviewSkipList
    private let load: (_ kind: String, _ installation: String) -> Data?
    /// Writes a record, or removes it for nil. False when that failed.
    private let save: (_ kind: String, _ installation: String, Data?) -> Bool
    private let forgetAbandoned: (String) -> Void
    private let send: Send
    private var server: [String: ReviewSkipList] = [:]
    private var pending: [String: ReviewSkipList] = [:]
    private var sending: Set<String> = []

    init(load: @escaping (_ kind: String, _ installation: String) -> Data?,
         save: @escaping (_ kind: String, _ installation: String, Data?) -> Bool,
         forgetAbandoned: @escaping (String) -> Void = { _ in }, send: @escaping Send) {
        self.load = load; self.save = save; self.forgetAbandoned = forgetAbandoned; self.send = send
    }

    /// The phone's own store, under the server's address and the installation that the view names.
    /// The phone's store for the app's server, which sends to that server.
    static func shared(_ app: AppStore) -> ReviewSkipStore {
        let client = app.client
        return local(server: LocalStore.server(app.baseURL), send: { try await client.sendReviewSkips($0) })
    }

    static func local(server: String, in store: LocalStore = .shared, send: @escaping Send) -> ReviewSkipStore {
        ReviewSkipStore(load: { kind, installation in
            try? store.record(server: server, kind: kind, id: installation)?.payload
        }, save: { kind, installation, data in
            do {
                if let data { try store.put(server: server, kind: kind, id: installation, data: data) }
                else { try store.remove(server: server, kind: kind, id: installation) }
                return true
            } catch { return false }
        }, forgetAbandoned: { installation in
            for rowKind in [ReviewSkipStore.kind, ReviewSkipStore.pendingKind] {
                let rows = (try? store.records(kind: rowKind)) ?? []
                for row in rows where row.updated < Date.now.addingTimeInterval(-abandonedAfter) {
                    let id = String(row.key.split(separator: "\u{1f}", omittingEmptySubsequences: false).last ?? "")
                    if row.server != server || id != installation { try? store.remove(server: row.server, kind: rowKind, id: id) }
                }
            }
        }, send: send)
    }

    /// The server's list with the skips not sent yet.
    func list(_ installation: String) -> ReviewSkipList {
        (server[installation] ?? ReviewSkipList()).merging(waiting(installation))
    }
    /// The server's latest list replaces the last one: the server merged other devices' skips
    /// and removed the entries that left Review.
    func accept(_ list: ReviewSkipList, for installation: String) { server[installation] = list }

    /// The entries of `list` that are new or changed wait to be sent.
    func write(_ list: ReviewSkipList, for installation: String) {
        let current = self.list(installation)
        let changed = list.entries.filter { current.entries[$0.key] != $0.value }
        guard !changed.isEmpty else { return }
        keep(waiting(installation).merging(ReviewSkipList(changed)), for: installation)
    }

    /// Sends the skips not sent yet, newest first, `limit` at a time. True when the list
    /// changed: the server answered, or refused skips it can never save, which go. A failed
    /// network keeps them for the next send.
    func sendPending(_ installation: String) async -> Bool {
        guard !sending.contains(installation) else { return false }
        sending.insert(installation)
        defer { sending.remove(installation) }
        var changed = false
        while true {
            let batch = waiting(installation).limited(seen: [], to: ReviewSkipList.limit)
            guard !batch.isEmpty else { break }
            do { server[installation] = try await send(batch) }
            catch let error as APIError where Self.refused(error) {}
            catch { break }
            changed = true
            // A skip made while the batch was out differs from what was sent, so it waits.
            keep(ReviewSkipList(waiting(installation).entries.filter { batch.entries[$0.key] != $0.value }), for: installation)
        }
        return changed
    }

    /// The server can never save these: a 4xx other than a timeout, a rate limit or an update gate.
    private static func refused(_ error: APIError) -> Bool {
        !error.isUpdateRequired && (400..<500).contains(error.status) && ![408, 429].contains(error.status)
    }

    /// The skips not sent yet. The first read also takes the list an earlier build kept,
    /// and removes that only once the skips not sent yet hold it.
    private func waiting(_ installation: String) -> ReviewSkipList {
        if let held = pending[installation] { return held }
        forgetAbandoned(installation)
        var list = load(Self.pendingKind, installation).flatMap { try? JSONDecoder().decode(ReviewSkipList.self, from: $0) } ?? ReviewSkipList()
        pending[installation] = list
        if let data = load(Self.kind, installation) {
            // A list a later build wrote stays for that build.
            let old = ReviewSkipList.read(data)
            if !old.newer {
                list = list.merging(old.list)
                if keep(list, for: installation) { _ = save(Self.kind, installation, nil) }
            }
        }
        return list
    }
    @discardableResult private func keep(_ list: ReviewSkipList, for installation: String) -> Bool {
        pending[installation] = list
        return save(Self.pendingKind, installation, list.isEmpty ? nil : (try? JSONEncoder().encode(list)))
    }
}

extension APIClient {
    /// Sends skips to the shared list. The answer is the whole list after the server's merge.
    /// The ids in the marks are keys, so no key strategy may touch them.
    func sendReviewSkips(_ list: ReviewSkipList) async throws -> ReviewSkipList {
        var request = try self.request(try url("/api/review-skips"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 25
        request.httpBody = try JSONEncoder().encode(list)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try JSONDecoder().decode(ReviewSkipList.self, from: data)
    }
}
