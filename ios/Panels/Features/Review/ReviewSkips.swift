import Foundation

/// Unsent offline Review skips on this phone.
///
/// The server evaluates all accepted skips directly on `GET /api/review/queue` and stamps every
/// card's `skip_mark`. The phone only persists skips that have not reached `POST /api/review-skips`
/// yet so they survive offline work and relaunches and retry automatically.
struct ReviewSkipList: Equatable, Sendable {
    struct Entry: Codable, Equatable, Sendable {
        var marks: ReviewSkipWireMarks
        /// When the entry was last skipped, in seconds since 1970.
        var at: Double
        /// True when every card of the entry is now skipped.
        var whole: Bool

        func merged(_ other: Entry) -> Entry {
            Entry(marks: marks.merged(other.marks), at: max(at, other.at),
                  whole: at == other.at ? whole || other.whole : (at > other.at ? whole : other.whole))
        }
    }

    /// The most skips one write sends.
    static let limit = 500

    private(set) var entries: [RecordKey: Entry] = [:]
    init(_ entries: [RecordKey: Entry] = [:]) { self.entries = entries }
    var isEmpty: Bool { entries.isEmpty }
    var keys: [RecordKey] { entries.keys.sorted { ($0.kind, $0.id) < ($1.kind, $1.id) } }

    /// True while an unsent local skip covers this card's server-stamped mark.
    func isSkipped(_ item: ReviewItem) -> Bool { entries[item.historyKey]?.marks.covers(item) ?? false }

    /// Records the card's server-stamped skip mark to send to `POST /api/review-skips`.
    /// `messagesThrough` stops each message mark at the newest message the card showed.
    func skipping(_ item: ReviewItem, at: Double, whole: Bool, messagesThrough: Int? = nil) -> ReviewSkipList {
        var next = self
        var marks = item.effectiveSkipMark
        if let shown = messagesThrough { marks.messages = marks.messages.mapValues { Optional(min($0 ?? shown, shown)) } }
        next.entries[item.historyKey] = Entry(marks: entries[item.historyKey]?.marks.merged(marks) ?? marks, at: at, whole: whole)
        return next
    }

    func merging(_ other: ReviewSkipList) -> ReviewSkipList {
        var next = self
        for (key, entry) in other.entries { next.entries[key] = entries[key]?.merged(entry) ?? entry }
        return next
    }

    /// Keeps the newest `limit` unsent skips.
    func limited(to limit: Int = Self.limit) -> ReviewSkipList {
        guard entries.count > limit else { return self }
        let ranked = entries.sorted { $0.value.at > $1.value.at }
        return ReviewSkipList(Dictionary(uniqueKeysWithValues: ranked.prefix(limit).map { ($0.key, $0.value) }))
    }
}

/// Wire encoding for `POST /api/review-skips` and local pending storage (`{"entries": [...]}`),
/// with timestamps in milliseconds. Plain `JSONDecoder`/`JSONEncoder` keeps conversation ID keys intact.
extension ReviewSkipList: Codable {
    private struct WireEntry: Codable {
        let kind: String
        let id: String
        let marks: ReviewSkipWireMarks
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
            entries[RecordKey(kind: row.kind, id: row.id)] = Entry(marks: row.marks, at: row.at / 1000, whole: row.whole)
        }
        self.init(entries)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        let rows = keys.map { key in
            let entry = entries[key]!
            return WireEntry(kind: key.kind, id: key.id, marks: entry.marks, at: (entry.at * 1000).rounded(.down), whole: entry.whole)
        }
        try c.encode(rows, forKey: .entries)
    }
}

/// Persists and flushes unsent Review skips for one server installation.
/// Accepted skips live on the server and arrive pre-evaluated on `GET /api/review/queue`.
@MainActor final class ReviewSkipStore {
    /// Unsent skips nobody has touched for this long belong to a server that is gone.
    static let abandonedAfter: TimeInterval = 30 * 24 * 60 * 60
    static let pendingKind = "review_skips_pending"
    typealias Send = @MainActor (ReviewSkipList) async throws -> Void

    private let load: (_ kind: String, _ installation: String) -> Data?
    private let save: (_ kind: String, _ installation: String, Data?) -> Bool
    private let forgetAbandoned: (String) -> Void
    private let send: Send
    private var pending: [String: ReviewSkipList] = [:]
    private var sending: Set<String> = []

    init(load: @escaping (_ kind: String, _ installation: String) -> Data?,
         save: @escaping (_ kind: String, _ installation: String, Data?) -> Bool,
         forgetAbandoned: @escaping (String) -> Void = { _ in }, send: @escaping Send) {
        self.load = load; self.save = save; self.forgetAbandoned = forgetAbandoned; self.send = send
    }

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
            let rows = (try? store.records(kind: ReviewSkipStore.pendingKind)) ?? []
            for row in rows where row.updated < Date.now.addingTimeInterval(-abandonedAfter) {
                let id = String(row.key.split(separator: "\u{1f}", omittingEmptySubsequences: false).last ?? "")
                if row.server != server || id != installation { try? store.remove(server: row.server, kind: ReviewSkipStore.pendingKind, id: id) }
            }
        }, send: send)
    }

    /// Unsent skips waiting to reach the server for `installation`.
    func pendingList(_ installation: String) -> ReviewSkipList { waiting(installation) }

    /// Records a skipped card locally until `POST /api/review-skips` accepts it.
    func enqueue(_ item: ReviewItem, at: Double, whole: Bool, messagesThrough: Int? = nil, for installation: String) {
        let next = waiting(installation).skipping(item, at: at, whole: whole, messagesThrough: messagesThrough).limited()
        keep(next, for: installation)
    }

    /// Sends unsent skips, newest first, `limit` at a time. Returns true when any batch was
    /// accepted or permanently refused (4xx other than 408/429/update gate).
    func sendPending(_ installation: String) async -> Bool {
        guard !sending.contains(installation) else { return false }
        sending.insert(installation)
        defer { sending.remove(installation) }
        var changed = false
        while true {
            let batch = waiting(installation).limited(to: ReviewSkipList.limit)
            guard !batch.isEmpty else { break }
            do { try await send(batch) }
            catch let error as APIError where Self.refused(error) {}
            catch { break }
            changed = true
            // A skip made while the batch was out differs from what was sent, so it stays queued.
            keep(ReviewSkipList(waiting(installation).entries.filter { batch.entries[$0.key] != $0.value }), for: installation)
        }
        return changed
    }

    private static func refused(_ error: APIError) -> Bool {
        !error.isUpdateRequired && (400..<500).contains(error.status) && ![408, 429].contains(error.status)
    }

    private func waiting(_ installation: String) -> ReviewSkipList {
        if let held = pending[installation] { return held }
        forgetAbandoned(installation)
        let list = load(Self.pendingKind, installation).flatMap { try? JSONDecoder().decode(ReviewSkipList.self, from: $0) } ?? ReviewSkipList()
        pending[installation] = list
        return list
    }

    @discardableResult private func keep(_ list: ReviewSkipList, for installation: String) -> Bool {
        pending[installation] = list
        return save(Self.pendingKind, installation, list.isEmpty ? nil : (try? JSONEncoder().encode(list)))
    }
}

extension APIClient {
    /// Sends unsent skips to `POST /api/review-skips`.
    func sendReviewSkips(_ list: ReviewSkipList) async throws {
        var request = try self.request(try url("/api/review-skips"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 25
        request.httpBody = try JSONEncoder().encode(list)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}
