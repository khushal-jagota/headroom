import Foundation
import Observation

/// The final Review page uses Chief's ordinary draft and the existing durable outbox.
@MainActor @Observable final class ReviewChiefMessageModel {
    static let attemptDraftID = "review-chief-attempt"
    static let chiefDraftID = "conversation:" + ConversationOwner.chief.path
    let composer: ConversationModel
    private let outbox: Outbox
    private(set) var attempt: OutgoingStore.Summary?
    private(set) var busy = false
    private(set) var error: String?
    private(set) var storageError: String?
    private var generation = 0
    private var api: APIClient?
    private var server: String { api.map { LocalStore.server($0.baseURL) } ?? "" }
    var sendBlocked: Bool { busy || storageError != nil || canRetrySend }
    var canRetrySend: Bool { attempt?.gaveUp == true }
    var note: String? {
        guard let attempt else { return nil }
        if attempt.gaveUp { return ConversationDelivery.unconfirmedNote }
        if attempt.refused { return attempt.note.isEmpty ? "The message did not reach Chief." : attempt.note }
        return attempt.note.isEmpty ? nil : attempt.note
    }

    init(outbox: Outbox = .shared) {
        self.outbox = outbox
        composer = ConversationModel(outgoingStore: outbox.store)
    }

    func restore(api: APIClient) {
        let changedServer = self.api?.baseURL != api.baseURL
        if changedServer { generation += 1; busy = false; attempt = nil; error = nil; storageError = nil }
        self.api = api
        // The shared composer only needs its draft. Review reads delivery from the index.
        composer.restore(owner: .chief, api: api, savedWork: [], recoverConversationID: false)
        composer.deliveryMode = "steer"
        refreshAttempt()
        if !changedServer, storageError == nil { composer.reloadDraft() }
    }

    func refreshAttempt() {
        guard api != nil else { return }
        do {
            let outgoing = try outbox.store.outgoing
            let latest = try outgoing.summaries(server: server, draftID: Self.attemptDraftID).last
            let previous = attempt
            attempt = latest
            storageError = nil
            // Only reload a draft the outbox actually restored. In particular, a
            // refusal cannot replace a newer draft or an edit still in the editor.
            if let latest, latest.refused, !latest.gaveUp, let completed = latest.completed,
               latest.refusalAttempt != previous?.refusalAttempt,
               (try? outgoing.captureDraft(server: server, id: Self.chiefDraftID))?.text?.updated == completed {
                composer.reloadDraft()
            }
        } catch {
            storageError = "The saved delivery status could not be read."
        }
    }

    func retrySend() {
        guard let api, !busy else { return }
        refreshAttempt()
        guard storageError == nil, let attempt, attempt.gaveUp else { return }
        do {
            let outgoing = try outbox.store.outgoing
            guard try outgoing.work(server: server, id: attempt.id)?.message != nil else {
                throw OutgoingStore.StoreError.missingWork
            }
            try outgoing.requeue(server: server, id: attempt.id)
            error = nil
            refreshAttempt()
            Task { await outbox.drain(api: api) }
        } catch {
            self.error = "The original message could not be retried."
        }
    }

    func send() async -> Bool {
        guard let api, !busy else { return false }
        refreshAttempt()
        guard !sendBlocked, !composer.preparingPhoto else { return false }
        let generation = self.generation
        let server = self.server
        busy = true; error = nil
        defer { if generation == self.generation { busy = false } }
        do {
            let outgoing = try outbox.store.outgoing
            let draft = try outgoing.captureDraft(server: server, id: Self.chiefDraftID)
            let content = try await composer.preparedContent(updateDraft: false)
            guard generation == self.generation, !content.isEmpty else { return false }
            refreshAttempt()
            guard storageError == nil, !canRetrySend else { return false }
            let created = Date.now
            let id = UUID().uuidString
            // Home picks Chief's current conversation. The send marks no messages read.
            let message = ConversationSend(conversationId: nil, content: content, mode: "steer",
                senderMessageId: id, sentAtUnixMilliseconds: Int64(created.timeIntervalSince1970 * 1000),
                ownerReadThroughSequence: 0)
            let work = PendingWork(id: id, created: created, kind: .message, owner: .chief,
                message: message, draftID: Self.attemptDraftID)
            try outgoing.enqueue(work, server: server, capturedDraft: draft)
            composer.reloadDraft()
            refreshAttempt()
            Task { await outbox.drain(api: api) }
            return true
        } catch is CancellationError { return false }
        catch { if generation == self.generation { self.error = error.localizedDescription }; return false }
    }
}
