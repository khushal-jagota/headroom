import CryptoKit
import Foundation
import Network
import Observation
#if DEBUG && targetEnvironment(simulator)
import os
#endif

/// One foreground drainer. Every action is saved before it is sent, keeps one identity,
/// and is sent again by itself until it settles or reaches the retry bound:
/// - a message resends with the same sender message ID; the server drops a repeat;
/// - a decision checks its receipt before every submit;
/// - a mark read only moves the read point forward;
/// - an ask answer checks its receipt after a refusal or a lost response.
@MainActor @Observable final class Outbox {
    static let shared = Outbox(store: .shared)
    let store: LocalStore
    private var draining: Set<String> = []
    private enum DrainWake { case changed, finished(String) }
    private var drainWakes: [String: AsyncStream<DrainWake>.Continuation] = [:]
    private var foregroundRunID = UUID()
    private var foregroundWakes: [String: (id: UUID, continuation: AsyncStream<Void>.Continuation)] = [:]
    /// Live only while the foreground loop watches the network path.
    var networkAvailable = true
    /// Recordings whose transcription request is in flight now. A saved recording outside
    /// it waits for its turn, offline included. Memory only.
    private(set) var transcriptionsInFlight: Set<String> = []
    @ObservationIgnored private let now: () -> Date
    private struct Backoff { let deadline: Date; let delay: TimeInterval }
    nonisolated static let initialRetryDelay: TimeInterval = 5
    nonisolated static let maximumRetryDelay: TimeInterval = 30
    /// Five unsettled attempts span about a minute of backoff (5, 10, 20, 30 seconds):
    /// enough to ride out a server restart, short enough that the lane soon moves on.
    nonisolated static let unsettledAttemptBound = 5
    nonisolated static let droppedUploadNote = "Not sent · the upload kept dropping."
    nonisolated static let missingVideoNote = "Not sent · the video file is gone."
    /// The saved video file is no longer on the phone, so no attempt can upload it.
    private struct MissingVideoBytes: Error {}
    /// Foreground memory only: a relaunch or a regained network path tries again at once.
    @ObservationIgnored private var backoff: [String: [String: Backoff]] = [:]
    init(store: LocalStore, now: @escaping () -> Date = { .now }) { self.store = store; self.now = now }

    // MARK: Reads

    func entries(_ server: String) -> [PendingWork] {
        _ = store.outgoingRevision(server)
        return works(server, (try? store.outgoing.allSummaries(server: server)) ?? [])
    }
    private func works(_ server: String, _ summaries: [OutgoingStore.Summary]) -> [PendingWork] {
        summaries.compactMap { try? store.outgoing.work(server: server, id: $0.id) }
    }
    func entries(_ server: String, conversationID: String) -> [PendingWork] {
        works(server, (try? store.outgoing.summaries(server: server, conversationID: conversationID)) ?? [])
    }
    func entries(_ server: String, draftID: String) -> [PendingWork] {
        works(server, (try? store.outgoing.summaries(server: server, draftID: draftID)) ?? [])
    }
    func work(_ server: String, id: String) -> PendingWork? { try? store.outgoing.work(server: server, id: id) }
    func reviewSummaries(_ server: String) -> [OutgoingStore.Summary] { (try? store.outgoing.reviewSummaries(server: server)) ?? [] }

    // MARK: Saving

    func save(_ work: PendingWork, server: String) throws { try store.outgoing.save(work, server: server) }
    func enqueue(_ work: PendingWork, api: APIClient) throws {
        let server = LocalStore.server(api.baseURL)
        var frozen = try Self.freezeDecision(work)
        if work.kind == .sendBack, let draftID = work.draftID, let note = work.guidance,
           let captured = try store.outgoing.captureDraft(server: server, id: draftID).text,
           captured.payload == Data(note.utf8) {
            frozen.decisionDraftUpdatedAt = captured.updated
        }
        try store.outgoing.enqueue(frozen, server: server)
        Task { await drain(api: api) }
    }

    /// Capture only versions that already belonged to the visible note or the
    /// prepared attachments. A later edit can restore the same words or files.
    func prepareApproval(_ work: PendingWork, server: String, noteCapturedAt: Date,
                         attachmentsCapturedAt: Date) async throws -> PendingWork {
        try await store.readOutgoing { outgoing in
#if DEBUG && targetEnvironment(simulator)
            try ApprovalFixture.holdStorage("draft")
#endif
            var frozen = try Self.freezeDecision(work)
            guard let id = work.draftID else { return frozen }
            let captured = try outgoing.captureDraft(server: server, id: id)
            if let note = work.guidance, let text = captured.text, text.updated <= noteCapturedAt,
               text.payload == Data(note.utf8) {
                frozen.decisionDraftUpdatedAt = text.updated
            }
            let attachments = captured.attachments.flatMap { saved in
                saved.updated <= attachmentsCapturedAt &&
                    (try? JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload)) == work.decisionAttachments
                    ? saved.updated : nil
            }
            frozen.decisionAttachmentVersion = .init(updatedAt: attachments)
            return frozen
        }
    }

    func saveApproval(_ work: PendingWork, proposal: TicketProposal, api: APIClient,
                      didSave: () -> Void) async throws {
        let server = LocalStore.server(api.baseURL)
        try await store.writeOutgoing(server: server, beforePublish: didSave) {
            try $0.enqueueApproval(work, server: server, proposal: proposal)
        }
        Task { await drain(api: api) }
    }

    private nonisolated static func freezeDecision(_ work: PendingWork) throws -> PendingWork {
        guard work.kind == .approval || work.kind == .sendBack else { return work }
        guard work.protectedDecisionBody == nil, let proposal = work.proposal, work.ticketID != nil else {
            throw OutgoingStore.StoreError.invalidTransition
        }
        let command: DecisionCommand
        if work.kind == .approval, let approval = work.approval {
            guard approval.proposalID == proposal.proposalID else { throw OutgoingStore.StoreError.invalidTransition }
            command = DecisionCommand(decision: "approve", field: proposal.field, proposalID: proposal.proposalID,
                usesProposalRevision: proposal.usesProposalRevision, nextCeiling: approval.nextCeiling,
                nextHolder: approval.nextHolder.map { DecisionHolder(kind: $0.kind, id: $0.id) }, message: work.guidance,
                attachments: work.decisionAttachments)
        } else if work.kind == .sendBack {
            command = DecisionCommand(decision: "send_back", field: proposal.field, proposalID: proposal.proposalID,
                usesProposalRevision: proposal.usesProposalRevision, message: work.guidance, attachments: work.decisionAttachments)
        } else { throw OutgoingStore.StoreError.invalidTransition }
        var frozen = work
        if command.attachments?.contains(where: { $0.localVideo != nil }) == true {
            frozen.decisionIntent = command
        } else {
            frozen.protectedDecisionBody = try APIClient.encodeReviewDecision(command)
        }
        frozen.protectedProposalCreatedAt = proposal.createdAt
        frozen.usesProposalRevision = proposal.usesProposalRevision ? true : nil
        frozen.proposal = nil; frozen.approval = nil; frozen.guidance = nil; frozen.decisionAttachments = nil
        return frozen
    }
    /// Save through the ordinary outgoing transaction, but let the notification
    /// response own its bounded delivery window. Never modify an open composer.
    @discardableResult
    func enqueueNotificationReply(_ reply: NotificationReply, text: String, notificationID: String, api: APIClient) throws -> String {
        let work = try NotificationReplies.work(reply: reply, text: text, notificationID: notificationID, selectedServer: api.baseURL)
        do { try store.outgoing.enqueue(work, server: LocalStore.server(api.baseURL)) }
        catch OutgoingStore.StoreError.duplicateIdentity { /* The original durable intent remains authoritative. */ }
        return work.id
    }
    func enqueueMarkRead(owner: ConversationOwner?, conversationID: String, through: Int, api: APIClient) async throws {
        let server = LocalStore.server(api.baseURL)
        try await store.writeOutgoing(server: server) {
            try $0.enqueueMarkRead(server: server, owner: owner, conversationID: conversationID, through: through)
        }
        Task { await drain(api: api) }
    }
    /// The outbox entry point for an answer to an agent's ask. Returns the answer's operation ID.
    @discardableResult
    func enqueueAskAnswer(_ answer: AskAnswer, owner: ConversationOwner, api: APIClient, draftID: String? = nil,
                          reviewAskWaitingSince: Double? = nil) throws -> String {
        // The question and the chosen labels are what a late answer says.
        guard !answer.questions.isEmpty, answer.questions.allSatisfy({ !$0.labels.isEmpty || $0.attachments?.isEmpty == false }) else {
            throw OutgoingStore.StoreError.invalidTransition
        }
        let server = LocalStore.server(api.baseURL)
        var answer = answer
        for index in answer.questions.indices {
            guard let key = answer.questions[index].draftID else { continue }
            let draft = try store.outgoing.captureDraft(server: server, id: key)
            answer.questions[index].textVersion = draft.text?.updated
            answer.questions[index].attachmentVersion = draft.attachments?.updated
        }
        var work = PendingWork(id: UUID().uuidString, created: now(), kind: .askAnswer, owner: owner, draftID: draftID, askAnswer: answer)
        work.reviewAskWaitingSince = reviewAskWaitingSince
        if let draftID { work.answerDraftUpdatedAt = try store.outgoing.captureDraft(server: server, id: draftID).text?.updated }
        try store.outgoing.enqueue(work, server: server)
        Task { await drain(api: api) }
        return work.id
    }
    /// The same answer always becomes the same late message, so a crash cannot send it twice.
    nonisolated static func lateAnswerMessageID(operationID: String) -> String {
        let hex = SHA256.hash(data: Data("late-ask-answer:\(operationID)".utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        let offsets = [0, 8, 12, 16, 20, 32]
        return zip(offsets, offsets.dropFirst()).map { lower, upper in
            String(hex[hex.index(hex.startIndex, offsetBy: lower)..<hex.index(hex.startIndex, offsetBy: upper)])
        }.joined(separator: "-")
    }

    // MARK: Foreground loop

    func run(api: APIClient) async {
        let runID = UUID(); foregroundRunID = runID
        let server = LocalStore.server(api.baseURL)
        let (wakes, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        foregroundWakes[server] = (runID, continuation)
        var wake = wakes.makeAsyncIterator()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor in
                guard let self, self.foregroundRunID == runID else { return }
                if available && !self.networkAvailable { self.backoff[server] = nil }
                self.networkAvailable = available
                continuation.yield(())
            }
        }
        monitor.start(queue: DispatchQueue(label: "app.panels.connection"))
        defer {
            monitor.cancel(); continuation.finish()
            if foregroundRunID == runID { foregroundRunID = UUID() }
            if foregroundWakes[server]?.id == runID { foregroundWakes[server] = nil }
        }
        while !Task.isCancelled {
            await drain(api: api, wakeForeground: false)
            let timer: Task<Void, Never>?
            if networkAvailable && !NativeBuildGate.requiresUpdate(api.baseURL) && !api.homeCompatibility.requiresUpdate, let delay = retryDelay(server: server) {
                timer = Task {
                    do { try await Task.sleep(for: .seconds(delay)); continuation.yield(()) } catch { }
                }
            } else { timer = nil }
            let event: Void? = await wake.next()
            timer?.cancel()
            if event == nil { return }
        }
    }
    /// When the earliest item that waits after a failed attempt may try again. Nil: nothing waits.
    func retryDelay(server: String) -> TimeInterval? {
        guard let rows = try? store.outgoing.runnable(server: server), !rows.isEmpty else { return nil }
        return rows.map { max(1, backoff[server]?[$0.id]?.deadline.timeIntervalSince(now()) ?? 0) }.min()
    }
    private func deferAttempt(server: String, id: String) {
        let delay = backoff[server]?[id].map { min(Self.maximumRetryDelay, $0.delay * 2) } ?? Self.initialRetryDelay
        backoff[server, default: [:]][id] = Backoff(deadline: now().addingTimeInterval(delay), delay: delay)
    }
    private func expire(_ server: String, now: Date = .now) throws {
        // Videos are reclaimed only by the launch sweep: a live note model may
        // still hold a file after its persisted draft or outgoing row is cleared.
        try removeExpiredAudio(store.outgoing.expire(server: server, now: now))
    }

    private func removeExpiredAudio(_ files: [String]) throws {
        for file in files {
            if try store.outgoing.audioIsUnowned(file) {
                try? FileManager.default.removeItem(at: LocalStore.directory.appendingPathComponent(file))
            }
        }
    }
    @discardableResult
    func clearFinished(_ server: String, now: Date = .now) -> [PendingWork] {
        do { try expire(server, now: now) }
        catch { store.saveError = error.localizedDescription }
        return entries(server)
    }

    // MARK: Retry by tap

    /// A refused message gets a new identity in its old place. A failed recording is transcribed again.
    @discardableResult
    func retry(_ id: String, api: APIClient, content: [ConversationSend.Piece]? = nil, reconcilesSequence: Int? = nil,
               imageWorkStarted: @escaping @Sendable () -> Void = {}) async -> String? {
        let server = LocalStore.server(api.baseURL)
        guard let work = work(server, id: id) else { return nil }
        do {
            if work.kind == .voice {
                try store.outgoing.retryVoice(server: server, id: id)
                Task { await drain(api: api) }
                return id
            }
            let original = try store.outgoing.summary(server: server, id: id)
            // An answer, and a message the server never settled, keep their identity: the
            // server may already hold them, and drops a repeat.
            if work.state == .failed, work.kind == .askAnswer || (work.kind == .message && content == nil && original?.gaveUp == true) {
                try store.outgoing.requeue(server: server, id: id)
                Task { await drain(api: api) }
                return id
            }
            guard work.state == .failed, var message = work.message else { return nil }
            // A message saved without a conversation only borrowed the one its first message
            // created, which a later refusal of that start can retire. It goes out without one.
            if let composed = try store.outgoing.composedMessage(server: server, id: id), composed.conversationId == nil { message = composed }
            let replacementContent: [ConversationSend.Piece]
            if let content { replacementContent = content }
            else {
                replacementContent = try await ConversationImagePreparation.prepare(message.content, imageWorkStarted: imageWorkStarted)
                guard try store.outgoing.summary(server: server, id: id) == original else { return nil }
            }
            let nextID = UUID().uuidString
            let next = ConversationSend(conversationId: message.conversationId, content: replacementContent, mode: message.mode,
                backendKey: message.backendKey, model: message.model, reasoningEffort: message.reasoningEffort, reasoningEffortIsSet: message.reasoningEffortIsSet,
                senderMessageId: nextID, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), ownerReadThroughSequence: message.ownerReadThroughSequence,
                reconcilesSequence: reconcilesSequence)
            let replacement = PendingWork(id: nextID, created: .now, kind: .message, owner: work.owner, message: next, draftID: work.draftID,
                priorMessageIDs: (work.priorMessageIDs ?? []) + [id])
            var capturedDraft: OutgoingStore.DraftCapture?
            if let recovery = work.rejectedPhotoDraft {
                let capture = try store.outgoing.captureDraft(server: server, id: recovery.id)
                let expectedText = recovery.originalText ?? message.content.compactMap(\.text).joined(separator: "\n")
                let savedPieces = capture.attachments.flatMap { try? JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) }
                if let completed = work.completed,
                   capture.text?.updated == completed, capture.attachments?.updated == completed,
                   capture.text?.payload == Data(expectedText.utf8), savedPieces == message.content.filter({ $0.piece != "text" }) {
                    capturedDraft = capture
                }
            }
            try store.outgoing.replace(server: server, id: id, with: replacement, capturedDraft: capturedDraft)
            Task { await drain(api: api) }
            return nextID
        } catch is OutgoingStore.StoreError { return nil }
        catch { if store.outgoingError == nil { store.saveError = error.localizedDescription }; return nil }
    }

    /// Remove deletes a failed item. Anything still waiting stays.
    func removeFailed(_ id: String, server: String) throws {
        guard work(server, id: id)?.state == .failed else { return }
        try store.outgoing.remove(server: server, ids: [id])
    }

    // MARK: Drain

    /// A task owns one lane until its request settles. Other lanes can use the second slot.
    func drain(api: APIClient, wakeForeground: Bool = true) async {
        let server = LocalStore.server(api.baseURL)
        if wakeForeground { foregroundWakes[server]?.continuation.yield(()) }
        guard !draining.contains(server) else { drainWakes[server]?.yield(.changed); return }
        draining.insert(server)
        let (wakes, continuation) = AsyncStream<DrainWake>.makeStream()
        drainWakes[server] = continuation
        defer { continuation.finish(); drainWakes[server] = nil; draining.remove(server) }
        do {
            let files = try await store.writeOutgoing(server: server) { try $0.expire(server: server) }
            try removeExpiredAudio(files)
        } catch { return }
        // Outside the foreground loop the flag can be stale, so a notification reply just tries.
        guard !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate, networkAvailable || foregroundWakes.isEmpty else { return }
        var visited: Set<String> = []
        var activeLanes: Set<String> = []
        await withTaskGroup(of: Void.self) { group in
            var wake = wakes.makeAsyncIterator()
            while !Task.isCancelled, !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate {
                let rows = (try? store.outgoing.runnable(server: server)) ?? []
                let open = Set(rows.map(\.id))
                backoff[server] = backoff[server]?.filter { open.contains($0.key) }
                let ready = rows.filter {
                    !visited.contains($0.id) && !activeLanes.contains($0.lane)
                        && (backoff[server]?[$0.id]?.deadline ?? .distantPast) <= now()
                }
                for row in ready where activeLanes.count < 2 && !activeLanes.contains(row.lane) {
                    visited.insert(row.id); activeLanes.insert(row.lane)
                    group.addTask {
                        await self.process(row, api: api, server: server)
                        continuation.yield(.finished(row.lane))
                    }
                }
                guard !activeLanes.isEmpty, let event = await wake.next() else { break }
                if case .finished(let lane) = event { activeLanes.remove(lane) }
            }
            group.cancelAll()
        }
    }

    /// How one failed request leaves its item.
    private enum Failure {
        /// The request did not reach the server, or the network dropped it: try again
        /// later with the same identity, quietly and without limit.
        case later
        /// The server answered without settling it: try again later, up to the bound.
        case unsettled(String)
        /// The server answered with a reply the phone cannot read: fail at once.
        case unreadable
        /// The server refused it. The note shows on the item.
        case refused(String)
        /// The app or home needs an update. Leave the saved item queued.
        case updateRequired
    }
    private static func isRefusal(_ error: APIError) -> Bool {
        !error.isUpdateRequired && (400..<500).contains(error.status) && ![408, 429].contains(error.status)
    }
    private static func classify(_ error: Error) -> Failure {
        if let error = error as? APIError {
            if error.isUpdateRequired { return .updateRequired }
            if isRefusal(error) { return .refused("Not sent · " + error.message) }
            return error.status == 0 ? .refused(error.message) : .unsettled("Not sent · " + error.message)
        }
        if error is MissingVideoBytes { return .refused(missingVideoNote) }
        if error is DecisionResponseError { return .refused("The server returned an invalid decision response. Refresh and review again.") }
        if error is DecodingError { return .unreadable }
        if ServerReadFailure.isPassing(error) { return .later }
        return .unsettled("Not sent · " + error.localizedDescription)
    }
    /// A connection that drops or times out while a file travels counts toward the bound,
    /// so a file that keeps dropping steps out of its line. No network, an unreachable
    /// server and a cancel still wait without limit: nothing behind it could go either.
    private static func classifyMessageFailure(_ error: Error, original: ConversationSend?) -> Failure {
        let carriesFile = original?.content.contains { $0.localVideo != nil || $0.piece == "image" } == true
        if carriesFile, let code = (error as? URLError)?.code, [.networkConnectionLost, .timedOut].contains(code) {
            return .unsettled(droppedUploadNote)
        }
        return classify(error)
    }
    private func settleFailure(_ failure: Failure, id: String, server: String, restoreMessageDraft: Bool = false) async {
        switch failure {
        case .later: deferAttempt(server: server, id: id)
        case .updateRequired: break
        case .unsettled(let note):
            if (try? await store.writeOutgoing(server: server) { try $0.countUnsettledAttempt(server: server, id: id, bound: Self.unsettledAttemptBound, note: note) }) == false {
                deferAttempt(server: server, id: id)
            }
        case .unreadable:
            _ = try? await store.writeOutgoing(server: server) { try $0.countUnsettledAttempt(server: server, id: id, bound: 1,
                note: "Not sent · the server's reply could not be read.") }
        case .refused(let note):
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: id, state: .failed, note: note, restoreRejectedMessageDraft: restoreMessageDraft) }
        }
    }

    private func process(_ row: OutgoingStore.Summary, api: APIClient, server: String) async {
        let work: PendingWork
        do {
            guard let saved = try store.outgoing.work(server: server, id: row.id) else {
                guard row.kind == PendingWork.Kind.message.rawValue else { return }
                throw OutgoingStore.StoreError.missingWork
            }
            work = saved
        } catch {
            await failUnreadableWork(row, server: server, note: "This saved item could not be read.")
            return
        }
        let complete: Bool
        switch work.kind {
        case .message: complete = work.message != nil && work.owner != nil
        case .voice: complete = work.audioFile != nil
        case .markRead: complete = work.readConversationID != nil && work.readThroughSequence != nil
        case .askAnswer: complete = work.askAnswer != nil
        case .approval, .sendBack: complete = true
        }
        guard complete else {
            await failUnreadableWork(row, server: server, note: "This saved item is incomplete.")
            return
        }
        switch work.kind {
        case .message: await processMessage(work, api: api, server: server)
        case .approval, .sendBack: await processDecision(row, work: work, api: api, server: server)
        case .voice: await processVoice(work, api: api, server: server)
        case .markRead: await processMarkRead(work, api: api, server: server)
        case .askAnswer: await processAskAnswer(row, work: work, api: api, server: server)
        }
    }

    private func failUnreadableWork(_ row: OutgoingStore.Summary, server: String, note: String) async {
        try? await store.writeOutgoing(server: server) { outgoing in
            if row.kind == PendingWork.Kind.message.rawValue, row.attempted {
                // The body cannot settle delivery. Keep the bytes and the original ID.
                _ = try outgoing.countUnsettledAttempt(server: server, id: row.id, bound: 1, note: note)
            } else {
                try outgoing.settle(server: server, id: row.id, state: .failed, note: note)
            }
        }
    }

    private func processMessage(_ work: PendingWork, api: APIClient, server: String) async {
        guard var message = work.message, let owner = work.owner else { return }
        do {
            if message.content.contains(where: { $0.localVideo != nil }) {
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                if delivery.frozenContent != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    delivery.frozenContent = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: work.id) }
                }
                let content: [ConversationSend.Piece]
                if let frozen = delivery.frozenContent { content = frozen }
                else {
                    content = try await resolveVideos(message.content, workID: work.id, owner: owner,
                        conversationID: message.conversationId, delivery: &delivery, api: api, server: server)
                    delivery.frozenContent = content
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: work.id) }
                }
                message = ConversationSend(conversationId: message.conversationId, content: content,
                    senderLabel: message.senderLabel, mode: message.mode, backendKey: message.backendKey,
                    model: message.model, reasoningEffort: message.reasoningEffort, reasoningEffortIsSet: message.reasoningEffortIsSet,
                    senderMessageId: message.senderMessageId, sentAtUnixMilliseconds: message.sentAtUnixMilliseconds,
                    ownerReadThroughSequence: message.ownerReadThroughSequence, reconcilesSequence: message.reconcilesSequence)
            }
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            let result = try await api.sendConversation(owner, message: message)
            // A refused first message leaves no conversation behind, so later messages keep
            // their own start.
            let conversationID = message.conversationId
            switch result.fate {
            case "refused":
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed,
                    note: "Not delivered · " + ConversationDelivery.refusalText(result.refusalReason), conversationID: conversationID, restoreRejectedMessageDraft: true) }
            case "suppressed":
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed,
                    note: "Not delivered · " + (result.reason ?? "no longer applicable"), conversationID: conversationID, restoreRejectedMessageDraft: true) }
            case "accepted", "recorded", "started", "injected", "queued":
                // Home holds the message. A later refusal arrives with its transcript row and receipt.
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent, conversationID: result.conversationId) }
            default:
                // Uncertain, or a fate this build does not know: settled, never resent, never shown as delivered.
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent, note: ConversationDelivery.unconfirmedNote,
                    conversationID: result.conversationId) }
            }
        } catch {
            await settleFailure(Self.classifyMessageFailure(error, original: work.message), id: work.id, server: server,
                restoreMessageDraft: true)
        }
    }

    /// Admission pins all uploads atomically. An expired or cancelled token cannot
    /// belong to an accepted or uncertain send. Admitted/linked tokens never expire.
    private func expiredUnadmittedVideos(_ delivery: VideoDeliveryState, api: APIClient) async throws -> Bool {
        var expired = false
        for uploadID in delivery.uploads.values {
            do {
                let status = try await api.videoUploadStatus(uploadID)
                if ["admitted", "linked"].contains(status.state) { return false }
                if ["failed", "cancelled"].contains(status.state) || status.expiresAt <= now().timeIntervalSince1970 { expired = true }
            } catch let error as APIError where error.status == 404 { expired = true }
        }
        return expired
    }

    /// Only an unfinished transfer or proof of expired, unadmitted uploads reaches
    /// this resolver. A ready token for accepted or uncertain delivery stays unchanged.
    private func resolveVideos(_ pieces: [ConversationSend.Piece], workID: String, owner: ConversationOwner,
                               conversationID: String?, delivery: inout VideoDeliveryState,
                               api: APIClient, server: String) async throws -> [ConversationSend.Piece] {
        let kind: String, destinationID: String
        switch owner {
        case .chief: kind = "chief"; destinationID = "chief"
        case .manager(let id): kind = "manager"; destinationID = id
        case .ticket(let id): kind = "ticket"; destinationID = id
        }
        let destination = VideoUploadDestination(kind: kind, id: destinationID, expectedConversationId: conversationID)
        var resolved: [ConversationSend.Piece] = []
        for piece in pieces {
            guard let video = piece.localVideo else { resolved.append(piece); continue }
            if let error = video.preparationError { throw APIError(status: 0, message: error) }
            var status: VideoUploadStatus?
            if let uploadID = delivery.uploads[video.id] {
                do { status = try await api.videoUploadStatus(uploadID) }
                catch let error as APIError where error.status == 404 { status = nil }
            }
            if let previous = status, previous.destination != destination {
                throw APIError(status: 0, message: "This video's destination changed. Remove it and attach it again.")
            }
            // The service cannot resume bytes. A transferring row belongs to a lost PUT.
            if let previous = status,
               !["reserved", "ready"].contains(previous.state) || previous.expiresAt <= now().timeIntervalSince1970 {
                if !["failed", "cancelled"].contains(previous.state) { try await api.cancelVideoUpload(previous.uploadId) }
                status = nil
            }
            if status?.state != "ready", !FileManager.default.fileExists(atPath: video.fileURL.path) { throw MissingVideoBytes() }
            if status == nil {
                status = try await api.reserveVideoUpload(video, destination: destination)
                delivery.uploads[video.id] = status!.uploadId
                try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: workID) }
            }
            if status!.state == "reserved" {
                status = try await api.uploadVideo(video.fileURL, uploadID: status!.uploadId)
            }
            guard let ready = status, ready.state == "ready" else {
                throw APIError(status: 0, message: status?.error ?? "The video upload did not finish. Try again.")
            }
            let size = await VideoAttachments.displaySize(video.fileURL)
            resolved.append(.init(piece: "attachment_upload", uploadId: ready.uploadId, width: size?.width, height: size?.height))
        }
        return resolved
    }

    private func processVoice(_ work: PendingWork, api: APIClient, server: String) async {
        guard let file = work.audioFile else { return }
        do {
            let audio = try Data(contentsOf: LocalStore.directory.appendingPathComponent(file))
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            transcriptionsInFlight.insert(work.id)
            defer { transcriptionsInFlight.remove(work.id) }
            let transcript = try await api.transcribeReviewAudio(audio)
            // The local transaction prevents a late duplicate response from appending twice.
            guard self.work(server, id: work.id) != nil else { return }
            try await store.writeOutgoing(server: server) { try $0.finishVoice(server: server, id: work.id, transcript: transcript) }
            if (try? store.outgoing.audioIsUnowned(file)) == true { try? FileManager.default.removeItem(at: LocalStore.directory.appendingPathComponent(file)) }
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileReadCorruptFile {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed, note: "The recording could not be read.") }
        } catch { await settleFailure(Self.classify(error), id: work.id, server: server) }
    }

    private func processMarkRead(_ work: PendingWork, api: APIClient, server: String) async {
        guard let conversationID = work.readConversationID, let through = work.readThroughSequence else { return }
        do {
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            _ = try await api.markConversationRead(conversationID, through: through)
            try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
        } catch is OutgoingStore.StoreError {
            // A higher read point replaced this one while it was in flight.
        } catch { await settleFailure(Self.classify(error), id: work.id, server: server) }
    }

    /// Check the receipt before retrying a lost response. Only a plain question
    /// answer can become a late message once its request is gone.
    private func processAskAnswer(_ row: OutgoingStore.Summary, work: PendingWork, api: APIClient, server: String) async {
        guard let answer = work.askAnswer else { return }
        do {
            if row.attempted, try await api.askAnswerReceipt(conversationID: answer.conversationID, operationID: work.id) != nil {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            var submission = answer
            let pieces = answer.questions.flatMap { $0.attachments ?? [] }
            if pieces.contains(where: { $0.localVideo != nil }) {
                guard let owner = work.owner else { throw OutgoingStore.StoreError.invalidTransition }
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                if delivery.frozenContent != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    delivery.frozenContent = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: work.id) }
                }
                if delivery.frozenContent == nil {
                    let ready = try await resolveVideos(pieces, workID: work.id, owner: owner,
                        conversationID: answer.conversationID, delivery: &delivery, api: api, server: server)
                    delivery.frozenContent = ready
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: work.id) }
                }
                guard let resolved = delivery.frozenContent, resolved.count == pieces.count else { throw OutgoingStore.StoreError.invalidTransition }
                var offset = 0
                for index in submission.questions.indices {
                    guard let count = submission.questions[index].attachments?.count else { continue }
                    submission.questions[index].attachments = Array(resolved[offset..<(offset + count)])
                    offset += count
                }
            }
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            let fate: String
            var refusalReason = "The agent did not take the answer. The question still waits."
            do { fate = try await api.answerAsk(submission, operationID: work.id) }
            catch let error as APIError where Self.isRefusal(error) {
                fate = "refused"
                refusalReason = error.message
            }
            guard fate == "refused" else {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            if try await api.askAnswerReceipt(conversationID: answer.conversationID, operationID: work.id) != nil {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            // The server also refuses when its write to the agent fails for a moment, and
            // the ask then waits again. A failed read of the ask is not proof it is gone.
            let waits: Bool
            do { waits = try await Self.askStillWaits(answer, api: api) }
            catch {
                await settleFailure(ServerReadFailure.isPassing(error) ? .later : .unsettled("Not sent · " + error.localizedDescription), id: work.id, server: server)
                return
            }
            if waits {
                await settleFailure(.refused("Not sent · " + refusalReason), id: work.id, server: server)
                return
            }
            // Never turn a grant or an attached file into a separate prompt.
            guard case .userInput = answer.request, !answer.hasAttachments else {
                await settleFailure(.refused("Not sent · This request is no longer open."), id: work.id, server: server)
                return
            }
            let messageID = Self.lateAnswerMessageID(operationID: work.id)
            let late = PendingWork(id: messageID, created: now(), kind: .message, owner: work.owner,
                message: ConversationSend(conversationId: answer.conversationID, content: [.init(text: answer.lateMessageText)],
                    senderMessageId: messageID, sentAtUnixMilliseconds: Int64(now().timeIntervalSince1970 * 1000)))
            try await store.writeOutgoing(server: server) { try $0.convertLateAnswer(server: server, id: work.id, message: late) }
            drainWakes[server]?.yield(.changed)
        } catch is OutgoingStore.StoreError {
        } catch { await settleFailure(Self.classify(error), id: work.id, server: server) }
    }

    /// Whether the conversation may still wait for this ask. An unknown reading counts as
    /// waiting. The view names only the newest waiting ask of each kind, so an older ask can
    /// hide behind it: while any ask of the same kind waits, this answer waits too.
    private static func askStillWaits(_ answer: AskAnswer, api: APIClient) async throws -> Bool {
        let status = try await api.conversationSnapshot(answer.conversationID, lens: .focus, transcript: false).status
        guard status.authority == "current" else { return true }
        switch answer.request {
        case .permission: return status.pendingPermission != nil
        case .userInput: return status.pendingUserInput != nil
        }
    }

    private func processDecision(_ fact: OutgoingStore.Summary, work: PendingWork, api: APIClient, server: String) async {
        guard let ticketID = fact.ticketID, let field = fact.proposalField, let proposalID = fact.proposalID,
              let captured = work.decisionIntent ?? work.protectedDecisionBody.flatMap({ try? APIClient.decoder().decode(DecisionCommand.self, from: $0) }),
              captured.usesProposalRevision == (work.usesProposalRevision == true) else {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed, note: "This saved decision could not be read. Review again.") }
            return
        }
        // The receipt comes first, every time. Only an explicit absence permits a submit.
        let identity = DecisionCommand(decision: fact.kind == "approval" ? "approve" : "send_back",
            field: field, proposalID: proposalID, usesProposalRevision: captured.usesProposalRevision)
        do {
            let receipt: DecisionReceipt
            if let existing = try await api.lookupReviewDecision(ticketID: ticketID, operationID: fact.id, command: identity) {
                receipt = existing
            } else {
                let body: Data
                let command: DecisionCommand
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                var frozenBody = work.protectedDecisionBody
                if work.decisionIntent != nil, frozenBody != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    // The absent receipt and unadmitted expired tokens prove that the
                    // original decision did not commit. Its captured intent and ID stay.
                    delivery.frozenDecisionBody = nil
                    frozenBody = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: fact.id) }
                }
                if let frozen = frozenBody {
                    body = frozen
                    command = try APIClient.decoder().decode(DecisionCommand.self, from: frozen)
                } else {
                    let attachments = try await resolveVideos(captured.attachments ?? [], workID: fact.id,
                        owner: .ticket(ticketID), conversationID: work.decisionConversationID, delivery: &delivery, api: api, server: server)
                    command = DecisionCommand(decision: captured.decision, field: captured.field,
                        proposalID: captured.proposalID, usesProposalRevision: captured.usesProposalRevision,
                        nextCeiling: captured.nextCeiling, nextHolder: captured.nextHolder,
                        message: captured.message, attachments: attachments)
                    body = try APIClient.encodeReviewDecision(command)
                    delivery.frozenDecisionBody = body
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: fact.id) }
                }
                try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: fact.id) }
                receipt = try await api.submitReviewDecision(ticketID: ticketID, operationID: fact.id, command: command, frozenBody: body)
            }
            try await settleDecision(receipt, id: fact.id, work: work, server: server)
        } catch is OutgoingStore.StoreError {
        } catch let error as DecisionResponseError where error == .unsupported {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed,
                note: "Not sent · Update the server before you approve or send back.") }
        } catch let error as APIError where [401, 403].contains(error.status) {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed,
                note: "Not sent · sign in or check your access to this ticket, then review again.") }
        } catch let error as APIError where Self.isRefusal(error) {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed, note: "Not sent · " + error.message) }
        } catch { await settleFailure(Self.classify(error), id: fact.id, server: server) }
    }
    private func settleDecision(_ receipt: DecisionReceipt, id: String, work: PendingWork, server: String) async throws {
        if receipt.outcome == "applied" {
            var draft: (id: String, text: String, updated: Date)?
            let command = try work.decisionIntent ?? work.protectedDecisionBody.map { try APIClient.decoder().decode(DecisionCommand.self, from: $0) }
            if let draftID = work.draftID, let updated = work.decisionDraftUpdatedAt, let text = command?.message {
                draft = (id: draftID, text: text, updated: updated)
            }
            let attachments = work.draftID.flatMap { id in command?.attachments.map { (id: id, pieces: $0) } }
            try await store.writeOutgoing(server: server) { [draft] in try $0.settle(server: server, id: id, state: .sent, decisionDraft: draft, decisionAttachments: attachments,
                attachmentVersion: work.decisionAttachmentVersion) }
        } else {
            try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: id, state: .failed,
                note: "Not sent · " + (receipt.error?.message ?? "This decision was refused. Review again.")) }
        }
    }
}

#if DEBUG && targetEnvironment(simulator)
/// The private Review fixture can pause storage before a lookup or commit and
/// keep dismissal completion separate. This code is absent from phone builds.
enum ApprovalFixture {
    static var enabled: Bool { ProcessInfo.processInfo.arguments.contains("--approval-fixture") }

    private static func checkpoint(_ name: String) -> URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard enabled, let index = arguments.firstIndex(of: "--conversation-stub"),
              arguments.indices.contains(index + 1),
              let server = SettingsServerAddress.fixtureOrigin(arguments[index + 1]) else { return nil }
        return server.appendingPathComponent("proof/approval/checkpoint/" + name)
    }

    static func holdStorage(_ name: String) throws {
        guard let url = checkpoint(name) else { return }
        precondition(!Thread.isMainThread, "Approval storage ran on the main thread")
        let ready = DispatchSemaphore(value: 0)
        let status = OSAllocatedUnfairLock(initialState: 0)
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 45)) { _, response, _ in
            status.withLock { $0 = (response as? HTTPURLResponse)?.statusCode ?? 0 }
            ready.signal()
        }.resume()
        guard ready.wait(timeout: .now() + 45) == .success, status.withLock({ $0 }) == 200 else {
            throw APIError(status: 0, message: "Fixture could not save the approval.")
        }
    }

    static func holdDismissal() async {
        guard let url = checkpoint("dismissal") else { return }
        _ = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 45))
    }
}
#endif
