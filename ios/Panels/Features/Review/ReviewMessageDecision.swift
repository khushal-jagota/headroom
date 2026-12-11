import Foundation
import Observation

/// Only message_to_owner events belong to the complete unread run, as on the web.
struct ReviewMessageEvent: Decodable, Identifiable, Sendable {
    let sequence: Int
    let kind: String
    let payload: Payload
    var id: Int { sequence }
    struct Payload: Decodable, Sendable {
        let text: String?
        let content: [Piece]?
        var pieces: [Piece] { content ?? text.map { [Piece(piece: "text", text: $0)] } ?? [] }
    }
    struct Piece: Decodable, Sendable {
        let piece: String
        var text: String? = nil
        var storedFileId: String? = nil
        var mediaType: String? = nil
        var fileName: String? = nil
    }
    static func unread(_ events: [Self], after: Int) -> [Self] {
        events.filter { $0.kind == "message_to_owner" && $0.sequence > after }.sorted { $0.sequence < $1.sequence }
    }
}

private struct ReviewMessageEvents: Decodable, Sendable { let events: [ReviewMessageEvent] }

extension APIClient {
    func reviewMessages(_ id: String, after: Int) async throws -> [ReviewMessageEvent] {
        let response: ReviewMessageEvents = try await get("/api/conversation/conversations/\(id)/events", query: [.init(name: "after", value: String(after))])
        return ReviewMessageEvent.unread(response.events, after: after)
    }
    /// The same run as the phone last read it, saved on the phone.
    @MainActor func savedReviewMessages(_ id: String, after: Int) -> [ReviewMessageEvent]? {
        let response: ReviewMessageEvents? = cached("/api/conversation/conversations/\(id)/events", query: [.init(name: "after", value: String(after))])
        return response.map { ReviewMessageEvent.unread($0.events, after: after) }
    }
    func currentConversation(_ owner: ConversationOwner) async throws -> String? {
        switch owner {
        case .chief: return try await chiefConversation().conversationId
        case .ticket(let id): return try await ticket(id).conversationId
        case .manager(let id): return try await manager(id).manager.conversationId
        }
    }
}

@MainActor @Observable final class ReviewMessageDecision {
    let composer: ConversationModel
    @ObservationIgnored private let savedWork: ((String) -> [PendingWork])?
    @ObservationIgnored private let refreshSavedWork: (String) -> Void
    init(composer: ConversationModel = ConversationModel(), savedWork: ((String) -> [PendingWork])? = nil,
         refreshSavedWork: @escaping (String) -> Void = { _ in }) {
        self.composer = composer
        self.savedWork = savedWork
        self.refreshSavedWork = refreshSavedWork
    }
    private func saved(_ server: String) -> [PendingWork] {
        if let savedWork { return savedWork(server) }
        guard let id = item?.conversationId else { return [] }
        let summaries = (try? LocalStore.shared.outgoing.replySummaries(server: server, conversationID: id)) ?? []
        guard let latest = summaries.last else { return [] }
        return [Outbox.shared.work(server, id: latest.id)].compactMap { $0 }
    }
    var events: [ReviewMessageEvent] = []
    var loaded = false
    private var addressCurrent: Bool?
    var historical: Bool { !(addressCurrent ?? item?.addressCurrent ?? true) }
    /// Address authority changes independently of the frozen displayed unread run.
    /// A message read that started earlier must not replace this current authority.
    func updateAddressCurrent(_ current: Bool) { addressCurrent = current }
    var busy: Bool { (loading && !loaded) || composer.sending }
    private var loading = false
    var error: String?
    private(set) var sendError: String?
    var attemptID: String?
    private var locallySavedReplyID: String?
    private var api: APIClient?
    private var item: ReviewItem?
    /// The view facts the loaded run was read for. The view carries no sequence that
    /// moves when a message joins an unread run, so these only say when a read-ahead is
    /// plainly out of date. The shown card reads its run again (see `load(shownAt:)`).
    private var loadedFreshness: String?
    /// When the read behind `events` started.
    private var readStarted: ContinuousClock.Instant?
    static func freshness(_ item: ReviewItem) -> String { "\(item.ownerReadThroughSequence)" }
    func isCurrent(for item: ReviewItem) -> Bool { loaded && loadedFreshness == Self.freshness(item) }
    var through: Int { events.last?.sequence ?? 0 }
    /// Only the visible card records a presentation. Read-ahead and artifacts can load
    /// messages that the owner has never seen.
    private(set) var presentedThrough: Int?
    func present(through: Int) { presentedThrough = through }
    /// Offline, for a run this phone never read: the newest message to the owner when the
    /// saved view was built. The card shows only its title and recap, and Mark read reads
    /// through this bound, so a later message stays unread. A read run always wins.
    private(set) var windowBound: Int?
    /// What Mark read acknowledges: the displayed run, or the window's bound before any read.
    var markReadThrough: Int { loaded ? through : windowBound ?? 0 }
    /// What Skip covers: the run on screen, or the window's bound before any read. A message
    /// that arrives while the card is open stays new.
    var skipThrough: Int { presentedThrough ?? windowBound ?? 0 }
    private(set) var attempt: PendingWork?
    @ObservationIgnored private var attemptFact: OutgoingStore.Summary?
    func refreshAttempt() {
        guard let api, let attemptID else { attempt = nil; return }
        let server = LocalStore.server(api.baseURL)
        if let savedWork {
            attempt = savedWork(server).first { $0.id == attemptID }
        } else {
            let fact = try? LocalStore.shared.outgoing.summary(server: server, id: attemptID)
            guard fact != attemptFact else { return }
            attemptFact = fact
            attempt = Outbox.shared.work(server, id: attemptID)
        }
        if let attempt, attempt.state == .failed, let message = attempt.message,
           composer.draft.isEmpty, composer.attachments.isEmpty {
            let draftID = "review-message:\(message.conversationId ?? "")"
            let draft = try? LocalStore.shared.record(server: server, kind: "draft", id: draftID)
            if let completed = attempt.completed, let draft, draft.updatedAt > completed { return }
            restoreDraft(from: message)
        }
    }

    /// This presentation can leave on its own save. A restored reply can only close
    /// a card if it covers the entire unread run, including the latest queue facts.
    var acceptedReplyThrough: Int? {
        guard let attempt, attempt.state != .failed, let bound = attempt.message?.ownerReadThroughSequence else { return nil }
        if attempt.id == locallySavedReplyID { return bound }
        let latest = max(through, item?.latestOwnerMessageSequence ?? 0)
        return latest > 0 && bound >= latest ? bound : nil
    }
    var accepted: Bool { acceptedReplyThrough != nil }

    /// The view supplies the read boundary and whether the address is still the
    /// owner's current conversation, so the unread run is the only read. A read
    /// already in flight is awaited rather than repeated.
    ///
    /// `shownAt` is when the card came on screen. A run read before then reads again,
    /// because messages can join it after a read-ahead. The earlier run stays on screen
    /// meanwhile. Mark read waits for the new read, and a reply uses the presentation
    /// that was on screen at the tap.
    func load(item: ReviewItem, api: APIClient, shownAt: ContinuousClock.Instant? = nil) async {
        await settled()
        guard !Task.isCancelled else { return }
        if isCurrent(for: item), let readStarted, shownAt.map({ readStarted >= $0 }) ?? true { return }
        guard let id = item.conversationId, let owner = item.owner else { return }
        let first = !loaded
        loading = true
        defer { loading = false }
        self.api = api; self.item = item
        let started = ContinuousClock.now
        refreshSavedWork(LocalStore.server(api.baseURL))
        if !loaded {
            composer.conversationID = id
            composer.restore(owner: owner, api: api, draftID: "review-message:\(id)", savedWork: self.saved(LocalStore.server(api.baseURL)))
            composer.deliveryMode = "steer"
        }
        var messages: [ReviewMessageEvent]
        var fromSavedCopy = false
        do {
            messages = try await api.reviewMessages(id, after: item.ownerReadThroughSequence)
        } catch {
            // Offline, the run the phone saved when it last read it stands in, so Mark read
            // and a reply work on it. The next connection reads it again.
            guard !Task.isCancelled, error is URLError, let cached = api.savedReviewMessages(id, after: item.ownerReadThroughSequence) else {
                if !Task.isCancelled, !(error is URLError) { self.error = error.localizedDescription }
                if !Task.isCancelled, error is URLError, !loaded, let bound = item.latestOwnerMessageSequence,
                   bound > item.ownerReadThroughSequence { windowBound = bound }
                return
            }
            messages = cached; fromSavedCopy = true
        }
        guard !Task.isCancelled else { return }
        events = messages
        if first {
            let server = LocalStore.server(api.baseURL)
            refreshSavedWork(server)
            attemptID = saved(server).last {
                $0.message?.conversationId == id && $0.message?.ownerReadThroughSequence != nil
            }?.id
            refreshAttempt()
            if let attempt, attempt.state != .failed, let message = attempt.message {
                if accepted { restoreDraft(from: message) }
                else if composer.draft == message.content.compactMap(\.text).joined(separator: "\n"),
                        composer.attachments == message.content.filter({ $0.piece != "text" }) {
                    clearAcceptedDraft()
                }
            }
        }
        loaded = true; loadedFreshness = fromSavedCopy ? nil : Self.freshness(item); readStarted = started; error = nil
    }
    /// Waits for a read in flight for subsequent reads and Mark read.
    private func settled() async {
        while loading {
            do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
        }
    }
    /// Reserve the shared action and capture its destination and boundary in the tap.
    @discardableResult
    func send(destinationIsCurrent: @escaping () -> Bool = { true },
              onSave: @escaping (Int) -> Void = { _ in }) -> Task<Bool, Never>? {
        guard let api, let item, let owner = item.owner, let id = item.conversationId,
              loaded, !events.isEmpty, !historical, destinationIsCurrent(), !busy, !accepted,
              !composer.preparingPhoto else { return nil }
        let refused = attempt.flatMap { $0.state == .failed ? $0 : nil }
        let through = refused?.message?.ownerReadThroughSequence ?? presentedThrough ?? 0
        let server = LocalStore.server(api.baseURL)
        let retryOriginal = refused.map {
            (try? LocalStore.shared.outgoing.summary(server: server, id: $0.id))??.gaveUp == true
        } ?? false
        let text = composer.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard retryOriginal || !text.isEmpty || !composer.attachments.isEmpty else { return nil }
        composer.sending = true
        sendError = nil
        return Task {
            defer { composer.sending = false }
            // A reply that gave up may already be on the server, so Try Again sends it as it
            // was, under its own ID, as the conversation's Try Again does.
            var content: [ConversationSend.Piece]?
            if !retryOriginal {
                do { content = try await composer.preparedContent() }
                catch is CancellationError { return false }
                catch { sendError = error.localizedDescription; return false }
            }
            // A resend names the refused row, so the view folds it away.
            var refusedRow: Int?
            if let refused, !retryOriginal {
                refusedRow = (try? await api.conversationReceipts(id, messageIDs: [refused.id]))?
                    .first { $0.senderMessageId == refused.id && $0.fate == "prompt_refused" }?.sourceSequence
            }
            guard !Task.isCancelled, !historical, self.item?.conversationId == id, self.item?.owner == owner,
                  destinationIsCurrent() else { return false }
            if let refused {
                // Replace a refusal with the current draft under a new ID, retaining its read boundary.
                guard let replacement = await Outbox.shared.retry(refused.id, api: api, content: content, reconcilesSequence: refusedRow) else {
                    sendError = Outbox.shared.store.saveError ?? "The reply could not be saved."
                    return false
                }
                didSaveReply(replacement, server: server, through: through, onSave: onSave)
                return true
            }
            guard let content else { return false }
            let messageID = UUID().uuidString
            var message = ConversationSend(conversationId: id, content: content,
                senderMessageId: messageID, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), ownerReadThroughSequence: through)
            message.mode = "steer"
            let work = PendingWork(id: messageID, created: .now, kind: .message, owner: owner, message: message)
            do {
                try Outbox.shared.enqueue(work, api: api)
                didSaveReply(messageID, server: server, through: through, onSave: onSave)
                return true
            } catch { sendError = error.localizedDescription; return false }
        }
    }
    private func didSaveReply(_ id: String, server: String, through: Int, onSave: (Int) -> Void) {
        attemptID = id
        locallySavedReplyID = id
        refreshSavedWork(server)
        refreshAttempt()
        onSave(through)
    }
    private func restoreDraft(from message: ConversationSend) {
        composer.draft = message.content.compactMap(\.text).joined(separator: "\n")
        composer.attachments = message.content.filter { $0.piece != "text" }
    }
    /// Saved in the outbox; the card moves on at once.
    func markRead() async -> Bool {
        await settled()
        let through = markReadThrough
        guard let api, let id = item?.conversationId, through > 0, !busy, !accepted else { return false }
        do { try await Outbox.shared.enqueueMarkRead(owner: item?.owner, conversationID: id, through: through, api: api); return true }
        catch { self.error = error.localizedDescription; return false }
    }
    func clearAcceptedDraft() {
        // The card can finish its exit after the same reply comes back refused.
        refreshAttempt()
        guard let attempt, attempt.state != .failed else { return }
        composer.draft = ""
        composer.attachments = []
    }
}
