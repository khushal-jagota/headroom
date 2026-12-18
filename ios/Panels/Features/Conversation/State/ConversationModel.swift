import Foundation
import Observation
import UniformTypeIdentifiers

@MainActor @Observable final class ConversationModel {
    @ObservationIgnored private let outgoingStore: LocalStore
    @ObservationIgnored private let imageWorkStarted: @Sendable () -> Void
    /// Values typed into credential request cards. Memory only, never saved with the conversation.
    @ObservationIgnored let credentialDrafts = CredentialRequestDrafts()
    init(outgoingStore: LocalStore = .shared, imageWorkStarted: @escaping @Sendable () -> Void = {}) {
        self.outgoingStore = outgoingStore
        self.imageWorkStarted = imageWorkStarted
    }
    var machineLocale: String?
    var machineId: String?
    var conversationMachineId: String?
    var presentedMachineId: String? { conversationMachineId ?? machineId }
    var conversationID: String? {
        didSet {
            guard oldValue != conversationID else { return }
            credentialDrafts.removeAll()
            restoreLens()
            invalidateReader()
        }
    }
    private var composerRevision = 0
    private var composerConfigurationGeneration = 0
    private var clearedMessageDrafts: [String: (revision: Int, draftKey: String)] = [:]
    var draft = "" { didSet { composerRevision += 1; saveDraft() } }
    private var persistenceAPI: APIClient?
    private var persistenceOwner: ConversationOwner?
    private var restoring = false
    private var customDraftID: String?
    private var recoversConversationIDFromOutbox = true
    private var draftKey: String { customDraftID ?? "conversation:" + (persistenceOwner?.path ?? "") }
    private func saveDraft() {
        guard !restoring, let api = persistenceAPI else { return }
        outgoingStore.saveDraft(draft, server: LocalStore.server(api.baseURL), id: draftKey)
    }
    func restore(owner: ConversationOwner, api: APIClient, draftID: String? = nil, savedWork: [PendingWork]? = nil, recoverConversationID: Bool = true) {
        recoversConversationIDFromOutbox = recoverConversationID
        guard persistenceAPI?.baseURL != api.baseURL || persistenceOwner != owner || customDraftID != draftID else { syncOutbox(savedWork: savedWork); return }
        composerConfigurationGeneration += 1
        preparingPhotos = [:]; preparingVideos = [:]; draftPreparationID = nil; preparingOutgoingID = nil; outgoingPreparationID = nil; preparedAttachments = []
        outgoing = []; retryAliases = [:]; supersededIDs = []; clearedMessageDrafts = [:]; refusedSequences = [:]
        sendFailure = nil
        credentialDrafts.removeAll()
        persistenceAPI = api; persistenceOwner = owner; customDraftID = draftID; restoring = true
        defer { restoring = false }
        restoreLens()
        items = []; expandedBodies = [:]; status = nil; older = nil
        loadedConversationID = nil; loadedLens = nil; pageProjectionVersion = nil
        visibleRows = []; liveRow = nil; liveReference = nil; liveTurnKey = nil; transcriptReadFailed = false
        displayByteSizes = [:]; attachments = []; lastDisplaySave = .distantPast; hasNewerHistory = false
        settledMessageIDs = Self.readSettled(outgoingStore, server: LocalStore.server(api.baseURL))
        draft = outgoingStore.draft(server: LocalStore.server(api.baseURL), id: draftKey) ?? ""
        if let data = try? outgoingStore.record(server: LocalStore.server(api.baseURL), kind: "attachments", id: draftKey)?.payload {
            attachments = (try? JSONDecoder().decode([ConversationSend.Piece].self, from: data)) ?? []
        }
        invalidateReader()
        if let id = conversationID,
           let data = try? LocalStore.shared.record(server: LocalStore.server(api.baseURL), kind: "cache", id: displayID(id))?.payload,
           let saved = try? JSONDecoder().decode(ConversationDisplaySnapshot.self, from: data),
           saved.schema == 1, saved.conversationID == id, saved.lens == lens.rawValue {
            status = saved.status
            items = saved.page.items; older = saved.page.older
            loadedLens = lens; loadedConversationID = id; pageProjectionVersion = saved.page.projectionVersion
            admitHistoryScope(saved.page.scope ?? .init(kind: "timeline", key: nil), keys: Set(items.map(\.key)))
            retainDisplay(openingAtLatest: true)
        }
        syncOutbox(savedWork: savedWork)
    }
    /// Re-read the owner's shared composer when another surface edited its draft.
    func reloadDraft() {
        guard let api = persistenceAPI else { return }
        restoring = true
        defer { restoring = false }
        let server = LocalStore.server(api.baseURL)
        // Assign only what changed: each assignment counts as a composer edit, and a
        // pending message refusal restores its draft only while no edit happened.
        let storedDraft = outgoingStore.draft(server: server, id: draftKey) ?? ""
        let storedAttachments = (try? outgoingStore.record(server: server, kind: "attachments", id: draftKey))
            .flatMap { try? JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) } ?? []
        if draft != storedDraft { draft = storedDraft }
        if attachments != storedAttachments { attachments = storedAttachments }
    }

    /// Change the displayed destination without changing the owner's unsent work
    /// or the destinations of messages already recorded in the outbox.
    func selectConversation(_ id: String?) {
        recoversConversationIDFromOutbox = false
        guard conversationID != id else { return }
        saveDisplay(force: true)
        conversationID = id
        conversationMachineId = nil
        items = []; expandedBodies = [:]; status = nil; older = nil
        loadedConversationID = nil; loadedLens = nil; pageProjectionVersion = nil
        visibleRows = []; liveRow = nil; liveReference = nil; liveTurnKey = nil; transcriptReadFailed = false
        liveConversationID = nil; displayByteSizes = [:]; lastDisplaySave = .distantPast
        replaceHistoryOnSnapshot = false; hasNewerHistory = false
        readThroughSequence = 0; readPositionConversationID = nil; hasUnread = false
        heldPrompts = []; error = nil; loadingOlder = false
        outgoing = []; retryAliases = [:]; supersededIDs = []
        outgoingText = [:]; outgoingAttachments = [:]
        backendKey = nil; selectedModel = nil; reasoningEffort = nil
        runningModel = nil; runningEffort = nil
        syncOutbox()
    }

    private(set) var readerGeneration = 0
    private var tailGeneration = 0
    private var historyGeneration = 0
    private var oversizedBodyKey: String?
    private var historyScopes = ConversationHistoryScopes()
    private struct DisplayWrite: Sendable {
        let snapshot: ConversationDisplaySnapshot
        let server: String
        let id: String
        let generation: Int
    }
    @ObservationIgnored private var displayEncodingTask: Task<Void, Never>?
    @ObservationIgnored private var pendingDisplayWrite: DisplayWrite?
    private var pageProjectionVersion: Int?
    private var currentRemoteKeys: Set<String> = []
    private var scopeKeys: [ConversationCursor.Scope: Set<String>] = [:]
    private var scopeOlder: [ConversationCursor.Scope: ConversationCursor] = [:]
    private var expandedScopes: Set<ConversationCursor.Scope> = [] { didSet { if oldValue != expandedScopes { projectionRevision += 1 } } }
    private var loadingScopes: Set<ConversationCursor.Scope> = [] { didSet { if oldValue != loadingScopes { projectionRevision += 1 } } }
    private(set) var scopeRevision = 0
    var retainedRanges: [ConversationRetainedRange] {
        scopeKeys.compactMap { scope, keys in
            let orders = items.filter { keys.contains($0.key) }.compactMap(\.order)
                .sorted { ($0.sequence, $0.slot) < ($1.sequence, $1.slot) }
            guard let first = orders.first, let last = orders.last else { return nil }
            return ConversationRetainedRange(scope: scope, first: first, last: last)
        }.sorted { ($0.scope.kind, $0.scope.key ?? "") < ($1.scope.kind, $1.scope.key ?? "") }
    }
    private var visibleRows: Set<String> = []
    // A stream can outrun a gesture indefinitely. Keep only the need for a fresh
    // snapshot and the read boundary of real rows received while the window is held.
    private enum WindowState { case current, waitingForRest, needsSnapshot, separated }
    @ObservationIgnored private var latestDelay: Task<Void, Never>?
    @ObservationIgnored private var snapshotTimeout: Task<Void, Never>?
    private(set) var showDeferredLatest = false
    private var windowState = WindowState.current {
        didSet {
            guard oldValue != windowState else { return }
            if oldValue == .needsSnapshot { reopenAtLatest = false }
            snapshotTimeout?.cancel()
            if !waitingForTrim {
                latestDelay?.cancel()
                latestDelay = nil
                showDeferredLatest = false
            } else if latestDelay == nil {
                latestDelay = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(300))
                    guard !Task.isCancelled else { return }
                    self?.showDeferredLatest = true
                }
            }
            if windowState == .needsSnapshot {
                snapshotTimeout = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(5))
                    guard !Task.isCancelled else { return }
                    self?.expireSnapshotWait()
                }
            }
        }
    }

    // The page can lose its connection or collapse to a status-only dock
    // before the new subscription starts. Never resume past missing rows.
    func expireSnapshotWait() {
        guard windowState == .needsSnapshot else { return }
        windowState = .current
        tailCoverage = nil
        scopeRevision += 1
    }
    @ObservationIgnored private var threadMoving = false
    @ObservationIgnored private(set) var reopenAtLatest = false
    private var deferredReadSequence = 0
    var waitingForTrim: Bool { windowState == .waitingForRest || windowState == .needsSnapshot }

    func setThreadMoving(_ moving: Bool) {
        threadMoving = moving
        if moving { reopenAtLatest = false }
        resumeWindowIfReady()
    }

    private func hasVisibleItem(in rows: [ConversationItem]) -> Bool {
        rows.contains { visibleRows.contains($0.key) || visibleRows.contains($0.id) }
    }

    // During fast bottom following the last layout can end without any
    // matching frames. Reopen at the newest page only if still following.
    // A gesture or a new measurement before it arrives restores the hold.
    func resumeWindowIfReady(followingLatest: Bool = false) {
        guard !threadMoving, windowState == .waitingForRest else { return }
        let measured = hasVisibleItem(in: items)
        guard measured || (followingLatest && !hasNewerHistory) else { return }
        reopenAtLatest = !measured
        windowState = .needsSnapshot
        // The transport saw the later frames, but the transcript did not. Reopen
        // without a resume cursor, once, through the existing subscription task.
        tailCoverage = nil
        scopeRevision += 1
    }

    private func deferWindow(_ rows: [ConversationItem]) {
        if windowState != .separated { windowState = .waitingForRest }
        deferredReadSequence = max(deferredReadSequence, rows.compactMap(\.sourceSequence).max() ?? 0)
    }

    // Explicit reads are already bounded by their individual in-flight requests.
    // A response can arrive after the user starts a new drag.
    private func waitForRest(generation: Int) async throws {
        while threadMoving && generation == readerGeneration {
            try await Task.sleep(for: ConversationScrollConfiguration.idleCheckInterval)
        }
        try Task.checkCancellation()
    }

    private var lastDisplaySave = Date.distantPast
    private var displayByteSizes: [String: (body: ConversationBody, count: Int)] = [:]
    @ObservationIgnored private let displayByteEncoder = JSONEncoder()
    private var replaceHistoryOnSnapshot = false
    private(set) var hasNewerHistory = false

    private func invalidateReader() {
        readerGeneration += 1
        windowState = .current
        deferredReadSequence = 0
        visibleRows = []
        historyGeneration += 1
        releaseOversizedBody()
        tailGeneration += 1
        pendingDisplayWrite = nil
        bodyErrors = [:]
        historyScopes = ConversationHistoryScopes()
        scopeKeys = [:]; scopeOlder = [:]; expandedScopes = []; loadingScopes = []; scopeRevision += 1
        currentRemoteKeys = []; tailCoverage = nil; tailFirstOrder = nil
        if let current = status { status = ConversationStatus(authority: "stale", turnRunning: nil, liveOutput: nil, rest: current.rest) }
    }
    private func displayID(_ id: String) -> String { "conversation-display:v1:" + id + ":" + lens.rawValue }
    private func releaseOversizedBody() {
        guard let key = oversizedBodyKey else { return }
        expandedBodies[key] = nil
        displayByteSizes["expanded:" + key] = nil
        oversizedBodyKey = nil
        // The cached row text shares this large string too.
        projectedRows = []; projectedRevision = -1
    }
    func setVisibleRows(_ ids: Set<String>) {
        visibleRows = ids.union(items.filter { ids.contains(retryAliases[$0.id] ?? $0.id) }.map(\.key))
        resumeWindowIfReady()
        if let key = oversizedBodyKey, !visibleRows.contains(key) {
            releaseOversizedBody()
        }
    }
    func returnToLatest(using service: any ConversationServing) async {
        replaceHistoryOnSnapshot = true
        await refresh(using: service, transcript: true)
    }
    private func admitHistoryScope(_ scope: ConversationCursor.Scope, keys: Set<String>) {
        scopeKeys[scope, default: []].formUnion(keys)
        let discarded = historyScopes.admit(scope, keys: keys, visibleKeys: visibleRows,
            active: .init(kind: "timeline", key: nil))
        let retained = historyScopes.scopes
        scopeKeys = scopeKeys.filter { retained.contains($0.key) }
        scopeOlder = scopeOlder.filter { retained.contains($0.key) }
        expandedScopes.formIntersection(retained)
        guard !discarded.isEmpty else { return }
        items.removeAll { discarded.contains($0.key) }
        expandedBodies = expandedBodies.filter { !discarded.contains($0.key) }
    }
    /// Compute unseen inline sizes before admission, without serializing on main.
    private func bodySizes(for incoming: [ConversationItem]) async -> [String: (body: ConversationBody, count: Int)] {
        var unseen: [String: ConversationBody] = [:]
        for item in incoming {
            guard let body = item.body?.value else { continue }
            let key = "inline:" + item.key
            if displayByteSizes[key]?.body != body { unseen[key] = body }
        }
        guard !unseen.isEmpty else { return [:] }
        return await Task.detached(priority: .utility) { [unseen] in
            let encoder = JSONEncoder()
            return unseen.mapValues { body in (body: body, count: (try? encoder.encode(body).count) ?? 0) }
        }.value
    }
    private func needsTrim(_ next: [ConversationItem], sizes: [String: (body: ConversationBody, count: Int)]) -> Bool {
        if next.count > ConversationRetention.itemLimit { return true }
        let result = ConversationRetention.retain(next, bodies: expandedBodies, visible: visibleRows,
            oversizedKey: oversizedBodyKey) { [self] key, body in
            if let size = sizes[key] ?? displayByteSizes[key], size.body == body { return size.count }
            return (try? displayByteEncoder.encode(body).count) ?? 0
        }
        guard let result else { return true }
        return result.removedOldest || result.removedNewest
    }

    private func retainDisplay(openingAtLatest: Bool = false) {
        let retained = ConversationRetention.retain(items, bodies: expandedBodies, visible: visibleRows, openingAtLatest: openingAtLatest, oversizedKey: oversizedBodyKey) { [self] key, body in
            if let previous = displayByteSizes[key], previous.body == body { return previous.count }
            let count = (try? displayByteEncoder.encode(body).count) ?? 0
            displayByteSizes[key] = (body, count)
            return count
        }
        guard let retained else {
            deferWindow(items)
            return
        }
        if retained.removedOldest, let first = retained.items.first?.order, let projection = pageProjectionVersion ?? older?.projectionVersion {
            older = ConversationCursor(projectionVersion: projection, lens: lens.rawValue,
                scope: .init(kind: "timeline", key: nil), order: first)
        }
        if retained.removedNewest { hasNewerHistory = true }
        items = retained.items; expandedBodies = retained.bodies
        if let key = oversizedBodyKey, retained.bodies[key] == nil { releaseOversizedBody() }
        let keys = Set(items.map(\.key))
        currentRemoteKeys.formIntersection(keys)
        bodyErrors = bodyErrors.filter { keys.contains($0.key) }
        historyScopes.retain(keys)
        for scope in scopeKeys.keys {
            scopeKeys[scope]?.formIntersection(keys)
            if scopeKeys[scope]?.isEmpty == true && !loadingScopes.contains(scope) {
                scopeKeys[scope] = nil; scopeOlder[scope] = nil
            }
        }
        let receivedIDs = Set(items.compactMap(\.senderMessageId))
        outgoingAttachments = outgoingAttachments.filter { receivedIDs.contains($0.key) || Set(outgoing.map(\.id)).contains($0.key) }
        displayByteSizes = displayByteSizes.filter { key, _ in
            if key.hasPrefix("inline:") { return keys.contains(String(key.dropFirst(7))) }
            return retained.bodies[String(key.dropFirst(9))] != nil
        }
    }
    func saveDisplay(force: Bool = false) {
        guard let api = persistenceAPI, let id = conversationID, let status,
              loadedConversationID == id, loadedLens == lens,
              force || Date().timeIntervalSince(lastDisplaySave) >= DisplayCacheConfiguration.checkpointInterval else { return }
        let stale = ConversationStatus(authority: "stale", turnRunning: nil, liveOutput: nil, rest: status.rest)
        let saved = ConversationDisplaySnapshot(schema: 1, conversationID: id, lens: lens.rawValue,
            page: ConversationPage(items: items, older: older, projectionVersion: pageProjectionVersion), status: stale)
        let write = DisplayWrite(snapshot: saved, server: LocalStore.server(api.baseURL), id: displayID(id), generation: readerGeneration)
        lastDisplaySave = .now
        if displayEncodingTask != nil { pendingDisplayWrite = write }
        else { encodeDisplay(write) }
    }
    /// One encode plus one replaceable pending snapshot. Encoding runs off main,
    /// then the reader generation decides whether its bytes can enter the cache.
    private func encodeDisplay(_ write: DisplayWrite) {
        displayEncodingTask = Task { [weak self] in
            let data = await Task.detached(priority: .utility) { try? JSONEncoder().encode(write.snapshot) }.value
            guard let self else { return }
            if let data, write.generation == self.readerGeneration {
                LocalStore.shared.enqueueCacheResponse(server: write.server, id: write.id, data: data)
            }
            self.displayEncodingTask = nil
            if let pending = self.pendingDisplayWrite {
                self.pendingDisplayWrite = nil
                self.encodeDisplay(pending)
            }
        }
    }

    private func refreshRejectedMessageDrafts(api: APIClient) {
        let server = LocalStore.server(api.baseURL)
        for (id, cleared) in clearedMessageDrafts {
            guard let fact = try? outgoingStore.outgoing.summary(server: server, id: id) else { continue }
            if fact.state == "failed" {
                if cleared.draftKey == draftKey {
                    if composerRevision == cleared.revision { reloadDraft() }
                    sendFailure = fact.note
                }
                clearedMessageDrafts.removeValue(forKey: id)
            } else if fact.state == "sent" {
                clearedMessageDrafts.removeValue(forKey: id)
            }
        }
    }
    private func retrySaved(_ id: String, api: APIClient) async {
        guard !sending, !preparingPhoto else { return }
        let revision = composerRevision
        let generation = composerConfigurationGeneration
        let identity = UUID()
        outgoingPreparationID = identity; preparingOutgoingID = id
        defer {
            if outgoingPreparationID == identity { outgoingPreparationID = nil; preparingOutgoingID = nil }
        }
        guard let next = await Outbox.shared.retry(id, api: api, reconcilesSequence: refusedSequences[id], imageWorkStarted: imageWorkStarted),
              generation == composerConfigurationGeneration,
              let work = Outbox.shared.work(LocalStore.server(api.baseURL), id: next),
              work.rejectedPhotoDraft?.id == draftKey else { return }
        clearedMessageDrafts.removeValue(forKey: id)
        if composerRevision == revision { reloadDraft() }
        clearedMessageDrafts[next] = (composerRevision, draftKey)
    }
    /// A failed saved message goes back to the composer, words and files, and leaves the
    /// outbox. A video whose file is gone stays out. The composer keeps what it held.
    func editFailed(_ id: String) {
        guard let api = persistenceAPI, !sending, !preparingPhoto, outgoing.first(where: { $0.id == id })?.editable == true,
              let work = Outbox.shared.work(LocalStore.server(api.baseURL), id: id), work.state == .failed, let message = work.message else { return }
        // A refused message already put its draft back in this composer.
        if let recovery = work.rejectedPhotoDraft, recovery.id == draftKey,
           (try? LocalStore.shared.outgoing.captureDraft(server: LocalStore.server(api.baseURL), id: draftKey))?.text?.updated == work.completed {
            removeFailed(id); return
        }
        let text = message.content.compactMap(\.text).joined(separator: "\n")
        if !text.isEmpty { draft = draft.isEmpty ? text : draft + "\n" + text }
        attachments += message.content.filter { piece in
            piece.piece != "text" && (piece.localVideo.map { FileManager.default.fileExists(atPath: $0.fileURL.path) } ?? true)
        }
        removeFailed(id)
    }
    func removeFailed(_ id: String) {
        guard let api = persistenceAPI else { return }
        do { try Outbox.shared.removeFailed(id, server: LocalStore.server(api.baseURL)) }
        catch { self.error = "The message could not be removed: \(error.localizedDescription)" }
        syncOutbox()
    }
    /// Sent messages that reached the transcript: their server row arrived once, or a receipt
    /// said that the server recorded them. The server's rows are the transcript, so such a
    /// message never draws again as a local row, even when its row is outside the window.
    /// One list for each server, as the web keeps its settled IDs. An ID stays for two days
    /// after it settled, however many messages settle in that time. That is longer than the
    /// outbox keeps a sent message (one day), so an ID never leaves before its message does.
    @ObservationIgnored private var settledMessageIDs: [String: Date] = [:]
    static let settledMessageLifetime = 2 * OutgoingStore.finishedLifetime
    private static let settledKind = "settled-messages"
    private static func readSettled(_ store: LocalStore, server: String, now: Date = .now) -> [String: Date] {
        guard let data = try? store.record(server: server, kind: settledKind, id: "conversation")?.payload,
              let stored = try? JSONDecoder().decode([String: Double].self, from: data) else { return [:] }
        let oldest = now.timeIntervalSince1970 - settledMessageLifetime
        return stored.filter { $0.value >= oldest }.mapValues { Date(timeIntervalSince1970: $0) }
    }
    private func settle(_ ids: [String]) {
        guard let api = persistenceAPI else { return }
        let added = ids.filter { settledMessageIDs[$0] == nil }
        guard !added.isEmpty else { return }
        let server = LocalStore.server(api.baseURL)
        let now = Date()
        // Another conversation on this server can have settled messages since this one read the list.
        var merged = Self.readSettled(outgoingStore, server: server, now: now)
        merged.merge(settledMessageIDs.filter { now.timeIntervalSince($0.value) <= Self.settledMessageLifetime }) { stored, _ in stored }
        for id in added { merged[id] = now }
        settledMessageIDs = merged
        if let data = try? JSONEncoder().encode(merged.mapValues(\.timeIntervalSince1970)) {
            try? outgoingStore.put(server: server, kind: Self.settledKind, id: "conversation", data: data)
        }
        // Remove in place: a rebuilt outbox would drop the held prompts that the settings added.
        // As in syncOutbox, a send of this phone stops drawing only once it finished. A message
        // queued on another device has no record here and goes at once.
        let settled = Set(added)
        outgoing.removeAll { row in
            guard settled.contains(row.id) else { return false }
            guard let fact = try? outgoingStore.outgoing.summary(server: server, id: row.id) else { return true }
            return fact.state == PendingWork.State.sent.rawValue
        }
    }
    func syncOutbox(savedWork: [PendingWork]? = nil) {
        guard let api = persistenceAPI, let owner = persistenceOwner else { return }
        refreshRejectedMessageDrafts(api: api)
        let previous = Dictionary(outgoing.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let received = Set(items.compactMap(\.senderMessageId))
        let delivered = Set(items.filter { $0.body?.value?.kind == "prompt" }.compactMap(\.senderMessageId))
        let settled = Set(settledMessageIDs.keys)
        func rendered(_ work: PendingWork) -> Outgoing {
            if let prior = work.priorMessageIDs, let first = prior.first {
                supersededIDs.formUnion(prior); retryAliases[work.id] = first
            }
            return Outgoing(id: work.id, text: work.message?.content.compactMap(\.text).joined(separator: "\n") ?? work.displayText,
                attachments: work.message?.content.filter { $0.piece != "text" } ?? [])
        }
        // A refusal shows a mark that retries on tap. A settled message whose delivery
        // home could not confirm keeps its note without a retry.
        func marked(_ row: Outgoing, state: String, note: String) -> Outgoing {
            var row = row
            let failed = state == PendingWork.State.failed.rawValue
            row.note = failed || (state == PendingWork.State.sent.rawValue && !note.isEmpty) ? note : nil
            // Try Again cannot upload a video whose file is gone; Edit and Remove still can act.
            row.retryable = failed && !row.attachments.contains { $0.localVideo.map { !FileManager.default.fileExists(atPath: $0.fileURL.path) } ?? false }
            row.savedFailure = failed
            // A message whose send went out and never settled may already be on the server.
            // Only Try Again keeps its identity, so Edit, which sends it as new, stays off.
            let fact = try? outgoingStore.outgoing.summary(server: LocalStore.server(api.baseURL), id: row.id)
            row.editable = failed && !(fact?.gaveUp == true && fact?.attempted == true)
            return row
        }
        if let savedWork {
            // Review supplies an already-selected snapshot, which can belong to
            // another store. Its membership and outcomes are authoritative here.
            settle(savedWork.filter { $0.kind == .message && $0.state == .sent && delivered.contains($0.id) }.map(\.id))
            outgoing = savedWork.compactMap { work -> Outgoing? in
                guard work.kind == .message, work.owner == owner, !supersededIDs.contains(work.id),
                    work.state != .sent || !(received.contains(work.id) || settled.contains(work.id)) else { return nil }
                return marked(previous[work.id] ?? rendered(work), state: work.state.rawValue, note: work.note)
            }.filter { !supersededIDs.contains($0.id) }
            return
        }
        let server = LocalStore.server(api.baseURL)
        if recoversConversationIDFromOutbox, conversationID == nil { conversationID = try? outgoingStore.outgoing.latestConversationID(server: server, owner: owner) }
        let selected = (try? outgoingStore.outgoing.conversationSummaries(server: server, owner: owner, conversationID: conversationID)) ?? []
        // A sent message whose prompt row arrived before the outbox loaded settles now.
        settle(selected.filter { $0.state == "sent" && delivered.contains($0.id) }.map(\.id))
        outgoing = selected.compactMap { fact -> Outgoing? in
            guard !supersededIDs.contains(fact.id), fact.state != "sent" || !(received.contains(fact.id) || settled.contains(fact.id)) else { return nil }
            // Intent bytes are immutable. Keep only the already-rendered content;
            // delivery updates replace metadata without decoding it again.
            if let row = previous[fact.id] { return marked(row, state: fact.state, note: fact.note) }
            guard let work = try? outgoingStore.outgoing.work(server: server, id: fact.id), work.owner == owner else { return nil }
            return marked(rendered(work), state: fact.state, note: fact.note)
        }.filter { !supersededIDs.contains($0.id) }
    }
    var lens: ConversationLens = .focus {
        didSet {
            guard oldValue != lens else { return }
            projectionRevision += 1
            invalidateReader()
            // Only the server knows which rows a narrower stop keeps. Wait for its page.
            if loadedLens.map({ Self.narrower(lens, than: $0) }) == true {
                items = []; expandedBodies = [:]; older = nil
                loadedConversationID = nil; loadedLens = nil; hasNewerHistory = false
            }
        }
    }

    private var lensPreferenceKey: String? {
        guard let api = persistenceAPI, let id = conversationID else { return nil }
        return "panels.conversation.lens.\(LocalStore.server(api.baseURL))|\(id)"
    }

    private static func narrower(_ lens: ConversationLens, than other: ConversationLens) -> Bool {
        let order = ConversationLens.allCases
        return order.firstIndex(of: lens)! < order.firstIndex(of: other)!
    }

    /// The stops this home serves, as its last snapshot said. They are kept per home, so the
    /// switch has its stops before the first read. A home older than Team serves Focus and Full,
    /// and the app never asks it for Team.
    private(set) var lenses: [ConversationLens] = [.focus, .full]

    private var servedLensesKey: String? {
        persistenceAPI.map { "panels.conversation.lenses.\(LocalStore.server($0.baseURL))" }
    }

    private func restoreLens() {
        lenses = servedLensesKey.flatMap { UserDefaults.standard.stringArray(forKey: $0) }
            .map { $0.compactMap(ConversationLens.init(rawValue:)) } ?? [.focus, .full]
        let saved = lensPreferenceKey
            .flatMap { UserDefaults.standard.string(forKey: $0) }
            .flatMap(ConversationLens.init(rawValue:)) ?? .focus
        lens = lenses.contains(saved) ? saved : .focus
    }

    private func admitServedLenses(_ names: [String]?) {
        let served = names.map { $0.compactMap(ConversationLens.init(rawValue:)) } ?? [.focus, .full]
        if served != lenses {
            lenses = served
            if let key = servedLensesKey { UserDefaults.standard.set(served.map(\.rawValue), forKey: key) }
        }
        if !served.contains(lens) { lens = .focus }
    }

    func selectLens(_ choice: ConversationLens) {
        lens = choice
        if let key = lensPreferenceKey {
            if choice == .focus { UserDefaults.standard.removeObject(forKey: key) }
            else { UserDefaults.standard.set(choice.rawValue, forKey: key) }
        }
    }

    var items: [ConversationItem] = [] { didSet { if oldValue != items { projectionRevision += 1; credentialDrafts.settle(items) } } }
    var expandedBodies: [String: ConversationBody] = [:] { didSet { if oldValue != expandedBodies { projectionRevision += 1 } } }
    private(set) var bodyErrors: [String: String] = [:]
    var status: ConversationStatus? {
        didSet {
            if oldValue?.requests != status?.requests { projectionRevision += 1 }
        }
    }
    var hasUnread = false
    private var readThroughSequence = 0
    private var readPositionConversationID: String?
    var heldPrompts: [ConversationConfiguration.HeldPrompt] = [] { didSet { if oldValue != heldPrompts { projectionRevision += 1 } } }
    var older: ConversationCursor?
    var error: String?
    var sending = false
    private(set) var sendFailure: String?
    var loadingOlder = false
    private(set) var olderPageRevision = 0
    var outgoing: [Outgoing] = [] { didSet { if oldValue != outgoing { projectionRevision += 1 } } }
    struct Outgoing: Identifiable, Equatable {
        let id: String
        let text: String
        var note: String?
        var retryable = false
        /// Failed in the outbox, so Remove applies.
        var savedFailure = false
        /// Failed in the outbox, and the server cannot hold it, so Edit cannot send it twice.
        var editable = false
        var attachments: [ConversationSend.Piece] = []
    }
    struct VideoPreparation: Identifiable {
        let id: UUID
        let fileName: String
        var progress: Double = 0
    }
    private(set) var preparingVideos: [UUID: VideoPreparation] = [:]
    var failedAttachment: String? { attachments.compactMap { $0.preparationError ?? $0.localVideo?.preparationError }.first }
    private(set) var preparingPhotos: [UUID: String] = [:]
    private var draftPreparationID: UUID?
    var preparingDraftPhotos: Bool { draftPreparationID != nil }
    private(set) var preparingOutgoingID: String?
    private var outgoingPreparationID: UUID?
    var preparingPhoto: Bool { !preparingVideos.isEmpty || !preparingPhotos.isEmpty || preparingDraftPhotos || preparingOutgoingID != nil }
    private var preparedAttachments: [ConversationSend.Piece] = []
    var deliveryMode = "steer"
    /// The conversation's backend can join a running turn, as the server last said.
    var supportsSteer = true
    var attachments: [ConversationSend.Piece] = [] {
        didSet {
            composerRevision += 1
            guard !restoring, let api = persistenceAPI else { return }
            do {
                try outgoingStore.put(server: LocalStore.server(api.baseURL), kind: "attachments", id: draftKey, data: JSONEncoder().encode(attachments))
            }
            catch { self.error = "Attachments could not be saved: \(error.localizedDescription)" }
        }
    }
    @discardableResult func attachPhoto(fileName: String, data: @escaping @Sendable () -> Data?) async -> Bool {
        await attachPhoto(fileName: fileName, type: .jpeg) {
            await Task.detached(priority: .userInitiated, operation: data).value
        }
    }

    /// Keep the draft busy while the picker or camera supplies the photo.
    @discardableResult func attachPhoto(fileName: String, type: UTType, load: () async throws -> Data?) async -> Bool {
        let generation = composerConfigurationGeneration
        let identity = UUID()
        preparingPhotos[identity] = fileName
        defer { preparingPhotos.removeValue(forKey: identity) }
        do {
            let bytes = try await load()
            guard generation == composerConfigurationGeneration else { return false }
            guard let bytes else { throw ConversationImagePreparation.Failure.unreadable }
            preparingPhotos.removeValue(forKey: identity)
            return await attach(bytes, type: type, fileName: fileName)
        } catch {
            if generation == composerConfigurationGeneration { self.error = error.localizedDescription }
            return false
        }
    }
    /// The source stays alive until its file is copied into the persistent video store.
    @discardableResult func attachVideo(fileName: String, load: () async throws -> URL,
                                       release: (URL) -> Void = { _ in }) async -> Bool {
        let generation = composerConfigurationGeneration
        let originServer = persistenceAPI.map { LocalStore.server($0.baseURL) }
        let originDraft = draftKey
        let identity = UUID()
        preparingVideos[identity] = VideoPreparation(id: identity, fileName: fileName)
        defer { preparingVideos.removeValue(forKey: identity) }
        do {
            let source = try await load()
            defer { release(source) }
            let video = try await VideoAttachments.importFile(source, fileName: fileName) { [weak self] progress in
                Task { @MainActor in
                    guard let self, self.composerConfigurationGeneration == generation else { return }
                    self.preparingVideos[identity]?.progress = progress
                }
            }
            try retainAttachment(.init(piece: "attachment_upload",
                                       mediaType: UTType(filenameExtension: (video.fileName as NSString).pathExtension)?.preferredMIMEType ?? "video/mp4",
                                       fileName: video.fileName, localVideo: video),
                                 originServer: originServer, originDraft: originDraft)
            return video.preparationError == nil
        } catch {
            let failed = ConversationSend.Piece(piece: "file", fileName: fileName, preparationError: error.localizedDescription)
            do { try retainAttachment(failed, originServer: originServer, originDraft: originDraft) }
            catch { self.error = "Attachment could not be saved: \(error.localizedDescription)" }
            return false
        }
    }
    /// A picker belongs to the draft that opened it, even if navigation changes during intake.
    private func retainAttachment(_ piece: ConversationSend.Piece, originServer: String?, originDraft: String) throws {
        if originServer == persistenceAPI.map({ LocalStore.server($0.baseURL) }), originDraft == draftKey {
            attachments.append(piece)
        } else if let originServer {
            let saved = try LocalStore.shared.record(server: originServer, kind: "attachments", id: originDraft)
            var pieces = try saved.map { try JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) } ?? []
            pieces.append(piece)
            try LocalStore.shared.put(server: originServer, kind: "attachments", id: originDraft, data: JSONEncoder().encode(pieces))
        } else {
            // An unconfigured composer has no other durable destination to restore.
            attachments.append(piece)
        }
    }
    /// Non-image Files picks inspect metadata before allocating their contents.
    /// Images use ImageIO's file-backed downsampling and the existing photo budget.
    @discardableResult func attachFile(_ url: URL, type: UTType?,
        fileSize: @escaping @Sendable (URL) throws -> Int? = { try $0.resourceValues(forKeys: [.fileSizeKey]).fileSize },
        read: @escaping @Sendable (URL) throws -> Data = { try Data(contentsOf: $0) }) async -> Bool {
        let originServer = persistenceAPI.map { LocalStore.server($0.baseURL) }
        let originDraft = draftKey
        let image = type?.conforms(to: .image) == true
        let identity = UUID()
        if image { preparingPhotos[identity] = url.lastPathComponent }
        defer { preparingPhotos.removeValue(forKey: identity) }
        do {
            if image {
                let prepared = try await ConversationImagePreparation.prepareFile(url, imageWorkStarted: imageWorkStarted)
                // Preserve the combined budget while allowing navigation during ImageIO.
                while originServer == persistenceAPI.map({ LocalStore.server($0.baseURL) }), originDraft == draftKey {
                    let previous = attachments
                    let combined = try await ConversationImagePreparation.prepare(previous + [prepared],
                        alreadyPrepared: preparedAttachments + [prepared], imageWorkStarted: imageWorkStarted)
                    guard originServer == persistenceAPI.map({ LocalStore.server($0.baseURL) }), originDraft == draftKey else { break }
                    guard attachments == previous else { continue }
                    attachments = combined
                    preparedAttachments = combined
                    return true
                }
                try retainAttachment(prepared, originServer: originServer, originDraft: originDraft)
            } else {
                let piece = try await Task.detached(priority: .userInitiated) {
                    try FileAttachments.piece(url, type: type, fileSize: fileSize, read: read)
                }.value
                try retainAttachment(piece, originServer: originServer, originDraft: originDraft)
            }
            return true
        } catch {
            do {
                try retainAttachment(.init(piece: "file", fileName: url.lastPathComponent,
                                           preparationError: error.localizedDescription),
                                     originServer: originServer, originDraft: originDraft)
            } catch { self.error = "Attachment could not be saved: \(error.localizedDescription)" }
            return false
        }
    }
    @discardableResult func attach(_ data: Data, type: UTType?, fileName: String) async -> Bool {
        let image = type?.conforms(to: .image) == true
        guard image || data.count <= FileAttachments.maximumBytes else { error = FileAttachments.tooLarge; return false }
        guard image else {
            attachments.append(.init(piece: "file", data: data.base64EncodedString(),
                mediaType: type?.preferredMIMEType ?? "application/octet-stream", fileName: fileName))
            return true
        }
        let identity = UUID()
        let generation = composerConfigurationGeneration
        let mediaType = type?.preferredMIMEType ?? "image/jpeg"
        preparingPhotos[identity] = fileName
        defer { preparingPhotos.removeValue(forKey: identity) }
        do {
            let piece = await Task.detached(priority: .userInitiated) {
                ConversationSend.Piece(piece: "image", data: data.base64EncodedString(), mediaType: mediaType, fileName: fileName)
            }.value
            let prepared = try await ConversationImagePreparation.prepare([piece], imageWorkStarted: imageWorkStarted)
            // Another attachment can arrive, or be removed, while this photo converts.
            // Only the combined budget needs another pass; accepted photos skip ImageIO.
            while true {
                guard generation == composerConfigurationGeneration else { return false }
                let previous = attachments
                let combined = try await ConversationImagePreparation.prepare(previous + prepared,
                    alreadyPrepared: preparedAttachments + prepared, imageWorkStarted: imageWorkStarted)
                guard generation == composerConfigurationGeneration else { return false }
                guard attachments == previous else { continue }
                attachments = combined
                preparedAttachments = combined
                return true
            }
        } catch {
            if generation == composerConfigurationGeneration { self.error = error.localizedDescription }
            return false
        }
    }
    func preparedContent(updateDraft: Bool = true) async throws -> [ConversationSend.Piece] {
        if let failedAttachment { throw NSError(domain: "AttachmentPreparation", code: 1, userInfo: [NSLocalizedDescriptionKey: failedAttachment]) }
        guard !preparingPhoto else { throw CancellationError() }
        let revision = composerRevision
        let generation = composerConfigurationGeneration
        let captured = attachments
        let identity = UUID()
        draftPreparationID = identity
        defer { if draftPreparationID == identity { draftPreparationID = nil } }
        let prepared: [ConversationSend.Piece]
        do {
            prepared = try await ConversationImagePreparation.prepare(captured,
                alreadyPrepared: preparedAttachments, imageWorkStarted: imageWorkStarted)
        } catch {
            guard revision == composerRevision, generation == composerConfigurationGeneration else { throw CancellationError() }
            throw error
        }
        guard revision == composerRevision, generation == composerConfigurationGeneration else { throw CancellationError() }
        if updateDraft {
            if prepared != attachments { attachments = prepared }
            preparedAttachments = prepared
        }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return (text.isEmpty ? [] : [.init(text: text)]) + prepared
    }
    private var outgoingText: [String: String] = [:]
    private var outgoingAttachments: [String: [ConversationSend.Piece]] = [:]
    var backendKey: String?
    var selectedModel: String?
    var reasoningEffort: String?
    // What the conversation runs on, as the server last said. The server holds a message
    // that names a different model until a new turn, so only a real change is sent.
    private var runningModel: String?
    private var runningEffort: String?
    private func configureIntent(_ message: inout ConversationSend) {
        message.mode = deliveryMode
        message.backendKey = conversationID == nil ? backendKey : nil
        message.model = conversationID == nil || selectedModel != runningModel ? selectedModel : nil
        let effortChanged = conversationID == nil || reasoningEffort != runningEffort
        message.reasoningEffort = effortChanged ? reasoningEffort : nil
        message.reasoningEffortIsSet = effortChanged
    }
    private var supersededIDs: Set<String> = [] { didSet { if oldValue != supersededIDs { projectionRevision += 1 } } }
    private var liveRow: ConversationRow? { didSet { if oldValue != liveRow { projectionRevision += 1 } } }
    private var liveTurnKey: String?
    private var refreshing = false
    private var refreshAgain = false
    private var requestedTranscript = false
    private var retryAliases: [String: String] = [:] { didSet { if oldValue != retryAliases { projectionRevision += 1 } } }
    /// Each refused message's row, which its resend names so the view folds it away.
    private var refusedSequences: [String: Int] = [:]

    private var projectionRevision = 0
    @ObservationIgnored private var projectedRevision = -1
    @ObservationIgnored private var projectedRows: [ConversationRow] = []
    @ObservationIgnored private(set) var projectionBuildCount = 0
    private var liveConversationID: String?
    private var liveReference: ConversationBodyReference?

    @ObservationIgnored private var projectedLayout = ConversationThreadLayout(rows: [], lens: .focus)
    @ObservationIgnored private var projectedCommandNames: [String: String] = [:]
    @ObservationIgnored private var projectedTurnDurations: [String: Double] = [:]

    var rows: [ConversationRow] { refreshProjection(); return projectedRows }
    /// Where each row stands in the thread, built with the rows, not on every redraw.
    var threadLayout: ConversationThreadLayout { refreshProjection(); return projectedLayout }

    /// Rebuilds the rows and what the rows look up (layout, command names, turn durations)
    /// once per change, so a redraw reads them instead of walking the items.
    private func refreshProjection() {
        let revision = projectionRevision
        guard projectedRevision != revision else { return }
        projectedRows = projectRows()
        var openedTurns: [Int: String] = [:]
        for item in items where item.kind == "turn" {
            if let sequence = item.order?.sequence ?? item.sourceSequence { openedTurns[sequence] = item.key }
        }
        projectedLayout = ConversationThreadLayout(rows: projectedRows, lens: lens, openedTurns: openedTurns)
        var names: [String: String] = [:], durations: [String: Double] = [:]
        var lastCommand: String?
        for item in items {
            if item.kind == "turn", let seconds = item.durationSeconds { durations[item.key] = seconds }
            guard let body = expandedBodies[item.key] ?? item.body?.value else { continue }
            if body.kind == "prompt" {
                let first = (body.content?.first { $0.piece == "text" }?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if let range = first.range(of: #"^/[\w:-]+"#, options: .regularExpression) { lastCommand = String(first[range]) }
            } else if body.kind == "command_reply", let lastCommand { names[item.key] = lastCommand }
        }
        projectedCommandNames = names
        projectedTurnDurations = durations
        projectedRevision = revision
        projectionBuildCount += 1
    }
    /// Whether the server's status names this live ask as the one waiting now. Only that one
    /// reads as waiting; an older live row reads as a plain request.
    func isCurrentRequest(_ body: ConversationBody, rowKey: String) -> Bool {
        let permission = body.kind == "permission_ask"
        return status?.requests.contains {
            $0.rowKey == rowKey && $0.kind == (permission ? "permission" : "user_input") &&
                $0.requestId == (permission ? body.askId : body.requestId)
        } == true
    }

    private func projectRows() -> [ConversationRow] {
        let received = Set(items.compactMap(\.senderMessageId))
        let map = Dictionary(items.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
        // Each run's newest call at hand, for when the call the server names has not arrived yet.
        var newestHeldCall: [String: String] = [:]
        for item in items {
            guard let group = item.workGroupKey, (item.rowKind ?? (expandedBodies[item.key] ?? item.body?.value)?.kind) == "tool_call" else { continue }
            newestHeldCall[group] = item.key
        }
        let remote = items.compactMap { item -> ConversationRow? in
            guard !supersededIDs.contains(item.id) else { return nil }
            let scope = item.historyScope
            if item.kind == "turn" {
                if lens != .full && item.settled == true && item.ending == "interrupted" { return nil }
                if item.settled == true && item.stopped == true && (item.toolCallCount ?? 0) == 0 && (item.foldedMessageCount ?? 0) == 0 { return nil }
                return ConversationRow(id: item.id, text: "", own: false, note: nil, item: item,
                    presentation: .turn, scopeExpanded: lens == .full || scope.map { expandedScopes.contains($0) } == true,
                    scopeLoading: scope.map { loadingScopes.contains($0) } == true)
            }
            if item.kind == "work_group" {
                // A run of one call is drawn as that call, which Full's timeline holds.
                guard lens == .full, item.entryCount != 1 else { return nil }
                return ConversationRow(id: item.id, text: "", own: false, note: nil, item: item,
                    presentation: .workGroup, scopeExpanded: scope.map { expandedScopes.contains($0) } == true,
                    scopeLoading: scope.map { loadingScopes.contains($0) } == true)
            }
            let body = expandedBodies[item.key] ?? item.body?.value
            let kind = item.rowKind ?? body?.kind
            if kind == "token_usage" { return nil }
            if lens != .full {
                // An opened turn can include steps. A subagent stands outside every run,
                // even before its deferred body arrives.
                if kind == "tool_call", item.workGroupKey != nil || (body != nil && body?.launchesSubagent != true) { return nil }
                if kind == "agent_message", body?.toOwner == false { return nil }
                if item.foldRule == "earlier_message", let key = item.turnKey, let turn = map[key],
                   turn.settled == true, turn.latestMessageKey != item.key,
                   !expandedScopes.contains(.init(kind: "turn", key: key)) { return nil }
            }
            // A closed run keeps its calls out of sight, except in a live run: its newest call
            // (the one the server names, else the newest at hand until that one arrives) and any
            // call still running, so the run's line names a step and keeps its ring.
            if lens == .full, kind == "tool_call", let key = item.workGroupKey,
               let group = map[key], (group.entryCount ?? 0) > 1,
               !expandedScopes.contains(.init(kind: "work_group", key: key)) {
                let newest = group.latestEntryKey.flatMap { map[$0] == nil ? nil : $0 } ?? newestHeldCall[key]
                let running = body.map(ConversationToolCall.init)?.status == "running"
                guard group.settled != true, item.key == newest || running else { return nil }
            }
            guard let body else {
                return item.body?.reference == nil ? nil : ConversationRow(id: item.id, text: "Read message", own: false, note: nil, item: item)
            }
            guard !body.text.isEmpty || body.content?.contains(where: { $0.piece != "text" }) == true else { return nil }
            let local = outgoing.first { $0.id == item.senderMessageId }
            let note: String?
            switch body.kind {
            case "message_to_agent": note = body.deliveryFailure.map { "Not delivered · " + ConversationDelivery.refusalText($0) }
            case "prompt_refused": note = "Not delivered · " + (body.refusalDetail ?? ConversationDelivery.refusalText(body.reason))
            case "prompt_uncertain": note = ConversationDelivery.unconfirmedNote
            case "prompt_discarded": note = "Not delivered · no longer applicable"
            default: note = nil
            }
            let presentation: ConversationRow.Presentation
            switch body.kind {
            case "prompt", "prompt_refused", "prompt_uncertain", "prompt_discarded", "message_to_agent": presentation = .message
            case "agent_message":
                let turn = item.turnKey.flatMap { map[$0] }
                let narration = lens == .full && turn.map { $0.settled != true || $0.latestMessageKey != item.key } == true
                presentation = body.toOwner == false || narration ? .narration : .message
            case "tool_call": presentation = .tool
            case "credential_request": presentation = .credential
            case "ticket_created": presentation = .ticket
            default: presentation = .system
            }
            return ConversationRow(id: retryAliases[item.id] ?? item.id, text: body.text, own: body.isOwnerPrompt, note: note,
                senderLabel: body.isPrompt && !body.isOwnerPrompt ? body.senderLabel : nil,
                retryID: local?.retryable == true ? local?.id : nil, item: item, body: body,
                pieces: body.content ?? [], presentation: presentation,
                attachments: local?.attachments ?? item.senderMessageId.flatMap { outgoingAttachments[$0] } ?? [])
        }
        // The server's order, as the web draws it: its rows by (sequence, slot), then the
        // messages it has not recorded yet in the order they were sent, then streaming text.
        // A queued message waits in the tray above the composer until the agent takes it, as on the web.
        let queued = Set(heldPrompts.map { $0.senderMessageId ?? $0.heldPromptId })
        var combined = remote + outgoing.filter { !received.contains($0.id) && !queued.contains($0.id) }.map {
            ConversationRow(id: retryAliases[$0.id] ?? $0.id, text: $0.text, own: true, note: $0.note, retryID: $0.retryable ? $0.id : nil,
                failedID: $0.savedFailure ? $0.id : nil, editableID: $0.editable ? $0.id : nil, attachments: $0.attachments)
        }
        if lens == .full, let liveRow, !liveRow.text.isEmpty { combined.append(liveRow) }
        // An agent message straight after an agent message in the same turn draws a short break
        // (ConversationThreadLayout gives it the break's gap). The agent's text still arriving
        // draws none, as the web's live output does.
        var previousAgentMessage = false
        var previousTurn: String?
        for index in combined.indices {
            let row = combined[index]
            let agentMessage = !row.own && row.body?.kind == "agent_message"
            let turn = row.item?.turnKey ?? previousTurn
            combined[index].breakBefore = previousAgentMessage && agentMessage && turn == previousTurn
            previousAgentMessage = agentMessage
            previousTurn = turn
        }
        return combined
    }
    /// The slash command a command reply answers: the nearest message before it, among the
    /// items held, that is one ("/status").
    func commandName(answeredBy reply: ConversationItem) -> String? {
        refreshProjection()
        return projectedCommandNames[reply.key]
    }
    /// How long a turn ran, by its key.
    func turnDuration(_ turnKey: String) -> Double? {
        refreshProjection()
        return projectedTurnDurations[turnKey]
    }
    var latestMessage: ConversationRow? {
        rows.last(where: { $0.own || $0.senderLabel != nil || ["agent_message", "user_input", "permission_ask"].contains($0.body?.kind ?? $0.item?.body?.value?.kind ?? "") || $0.id == liveRow?.id })
    }
    var latestLine: String {
        guard let row = latestMessage else { return "Conversation" }
        return row.previewText
    }
    /// The closed dock follows compact status facts without admitting transcript rows.
    var compactPreview: String {
        if let latest = latestMessage, latest.item == nil, latest.own { return latest.previewText }
        guard let status, status.authority == "current" else { return latestMessage?.previewText ?? "Conversation" }
        if let happened = status.rest.latestHappened,
           ["prompt", "agent_message", "streaming_agent_message"].contains(happened.kind),
           let excerpt = happened.excerpt {
            let sender = happened.kind == "prompt" ? happened.senderLabel ?? "You" : nil
            let label = sender.map { ["owner", "You"].contains($0) ? "You" : $0 }
            return label.map { $0 + ": " + excerpt } ?? excerpt
        }
        return status.rest.latestOwnerMessagePreview ?? latestMessage?.previewText ?? "Conversation"
    }

    /// Held prompts whose rows have arrived: the server's queue has moved on.
    var deliveredHeldPromptCount: Int {
        let received = Set(items.compactMap(\.senderMessageId))
        return heldPrompts.filter { received.contains($0.senderMessageId ?? $0.heldPromptId) }.count
    }
    func applyConfiguration(_ configuration: ConversationConfiguration) {
        conversationMachineId = configuration.machineId
        heldPrompts = configuration.heldPrompts
        if readPositionConversationID != conversationID {
            readPositionConversationID = conversationID
            readThroughSequence = 0
        }
        readThroughSequence = max(readThroughSequence, configuration.ownerReadThroughSequence ?? 0)
        hasUnread = (status?.rest.latestOwnerMessageSequence ?? 0) > readThroughSequence
        // The selection follows the conversation until the owner picks something else.
        if backendKey == nil || (selectedModel == runningModel && reasoningEffort == runningEffort) {
            backendKey = configuration.backendKey
            selectedModel = configuration.model
            reasoningEffort = configuration.reasoningEffort
        }
        runningModel = configuration.model
        runningEffort = configuration.reasoningEffort
        supportsSteer = configuration.supportsSteer
        // Steer is not offered for this backend, so the choice it would keep becomes Queue.
        if !supportsSteer && deliveryMode == "steer" { deliveryMode = "queue" }
        let received = Set(items.compactMap(\.senderMessageId))
        for held in configuration.heldPrompts {
            let id = held.senderMessageId ?? held.heldPromptId
            if !received.contains(id), settledMessageIDs[id] == nil, !outgoing.contains(where: { $0.id == id }) {
                outgoing.append(.init(id: id, text: held.text))
            }
        }
    }
    /// As on the desktop, a chat open in front is read through its newest row. Only rows
    /// this reader took from the server count: the saved copy shown while it connects,
    /// the dock and the phone's own outgoing rows earn nothing.
    func openReadBoundary(active: Bool) -> ConversationReadBoundary? {
        guard active, let id = conversationID, loadedConversationID == id, loadedLens == lens else { return nil }
        let sequence = max(deferredReadSequence, items.filter { currentRemoteKeys.contains($0.key) }.compactMap(\.sourceSequence).max() ?? 0)
        let alreadyRead = readPositionConversationID == id ? readThroughSequence : 0
        guard sequence > alreadyRead else { return nil }
        return ConversationReadBoundary(conversationID: id, throughSequence: sequence)
    }

    func acknowledgeOpenChat(active: Bool, using service: any ConversationServing) async {
        guard !Task.isCancelled, let boundary = openReadBoundary(active: active) else { return }
        if let api = persistenceAPI {
            // The read point moves on screen at once. The outbox carries it to the server.
            let generation = readerGeneration
            do {
                try await Outbox.shared.enqueueMarkRead(owner: persistenceOwner, conversationID: boundary.conversationID, through: boundary.throughSequence, api: api)
                guard generation == readerGeneration, conversationID == boundary.conversationID else { return }
                advanceReadPoint(boundary.throughSequence)
            } catch { self.error = error.localizedDescription }
            return
        }
        let generation = readerGeneration
        do {
            let confirmed = try await service.markConversationRead(boundary.conversationID, through: boundary.throughSequence)
            guard !Task.isCancelled, generation == readerGeneration, conversationID == boundary.conversationID else { return }
            advanceReadPoint(confirmed)
        } catch {
            // A read acknowledgment is idempotent; keep unread state on failure.
            // The next new row or the next opening tries again, never a poll alone.
        }
    }
    private func advanceReadPoint(_ through: Int) {
        if readPositionConversationID != conversationID {
            readPositionConversationID = conversationID
            readThroughSequence = 0
        }
        readThroughSequence = max(readThroughSequence, through)
        hasUnread = (status?.rest.latestOwnerMessageSequence ?? 0) > readThroughSequence
    }

    func applyHeldChange(_ result: ConversationHeldChange, senderID: String) {
        if result.discarded == true { setNote(senderID, "Not delivered · removed from queue") }
        else if let fate = result.fate {
            _ = applyDelivery(ConversationDelivery(conversationId: nil, fate: fate, refusalReason: result.refusalReason, reason: result.reason), id: senderID)
        }
    }
    // Cached or previous-lens heads may render before the first live snapshot.
    // Their scope tasks must wait for this reader's transcript admission.
    private var scopedTranscriptGeneration: Int?
    var scopeReaderReady: Bool {
        scopedTranscriptGeneration == readerGeneration && loadedConversationID == conversationID &&
            loadedLens == lens && !replaceHistoryOnSnapshot
    }
    private var loadedLens: ConversationLens?
    private var loadedConversationID: String?
    /// A read of this chat failed while it had no rows to show.
    private(set) var transcriptReadFailed = false
    /// The chat has no rows yet because none arrived, as opposed to a chat that is empty.
    var transcriptLoading: Bool { conversationID != nil && items.isEmpty && loadedConversationID != conversationID }

    func updateSpeechTranscript(_ text: String, prefix: String) {
        let prefix = prefix.trimmingCharacters(in: .whitespacesAndNewlines)
        let transcript = text.trimmingCharacters(in: .whitespacesAndNewlines)
        draft = [prefix, transcript].filter { !$0.isEmpty }.joined(separator: " ")
    }

    func refresh(using service: any ConversationServing, transcript: Bool) async {
        requestedTranscript = requestedTranscript || transcript
        refreshAgain = true
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        repeat {
            refreshAgain = false
            let transcript = requestedTranscript
            requestedTranscript = false
            await refreshSnapshot(using: service, transcript: transcript)
        } while refreshAgain && !Task.isCancelled
    }
    private func refreshSnapshot(using service: any ConversationServing, transcript: Bool) async {
        guard !Task.isCancelled, let id = conversationID else { return }
        let requestedLens = lens
        let generation = readerGeneration
        let streamGeneration = tailGeneration
        let tailHadSnapshot = tailCoverage != nil
        do {
            let snapshot = try await service.conversationSnapshot(id, lens: requestedLens, transcript: transcript)
            guard generation == readerGeneration else { return }
            try await admit(snapshot, id: id, lens: requestedLens, transcript: transcript, generation: generation, streamGeneration: streamGeneration,
                            tailHadSnapshot: tailHadSnapshot, using: service)
            error = nil
            await settleSideReads()
        } catch { if !Task.isCancelled, generation == readerGeneration { reportReadFailure(error) } }
    }
    /// A read that could not reach the server says nothing: the screen keeps what it has
    /// and reads again when the connection returns. With the conversation on screen, no
    /// connection error shows. Other failures still show.
    /// `transcript` is false for a read that does not bring rows, such as the chat settings.
    func reportReadFailure(_ error: Error, transcript: Bool = true) {
        // A home rolled back to before Team refuses the lens (422). Forget that it served Team
        // and read Focus. The saved choice stays, for when the home serves Team again.
        if lens == .team, (error as? APIError)?.status == 422 {
            lenses = [.focus, .full]
            if let key = servedLensesKey { UserDefaults.standard.removeObject(forKey: key) }
            lens = .focus
            return
        }
        if transcript, items.isEmpty, conversationID != nil { transcriptReadFailed = true }
        guard let note = ServerReadFailure.note(error), items.isEmpty || (error as NSError).domain != NSURLErrorDomain else { return }
        self.error = note
    }

    // MARK: Open tail

    /// The open tail's cursor and the first order of its window, both from its last snapshot.
    private var tailCoverage: Int?
    private var tailTranscript: Bool?
    private var tailFirstOrder: ConversationCursor.Order?
    var tailAfterSequence: Int? { tailCoverage }
    func tailAfterSequence(transcript: Bool) -> Int? {
        // A dock cursor proves status admission only. Changing demand needs a new
        // snapshot; an unchanged row will never be resent after that status cursor.
        tailTranscript == transcript && windowState == .current ? tailCoverage : nil
    }
    @discardableResult func beginTail(resuming: Bool = false) -> Int {
        tailGeneration += 1
        if !resuming { tailCoverage = nil; tailFirstOrder = nil }
        currentRemoteKeys = []
        return tailGeneration
    }
    func endTail(generation: Int) {
        guard generation == tailGeneration else { return }
        tailGeneration += 1
        // This cursor comes only from admitted live frames, never the display cache.
        // Keep it across socket changes so the server honors retained scope ranges.
        if let current = status {
            status = ConversationStatus(authority: "stale", turnRunning: nil, liveOutput: nil, rest: current.rest,
                stoppedWithoutEnding: current.stoppedWithoutEnding, runtimeEpoch: current.runtimeEpoch)
        }
        saveDisplay(force: true)
    }

    /// Applies one frame of the open tail without reading the transcript again. Only a
    /// changed live-output reference or unsettled outgoing messages read anything.
    /// Returns false when the stream must be reopened for a fresh snapshot: a reset, a
    /// gap, an invalidated window, or a changed runtime epoch or stop, as on the web.
    /// The server marks the window invalidated with every removed row; that removal is
    /// applied here, as the web applies it, and the stream stays open.
    func applyTail(_ frame: ConversationTailFrame, transcript: Bool = true, generation suppliedGeneration: Int? = nil, using service: any ConversationServing) async -> Bool {
        let generation = suppliedGeneration ?? tailGeneration
        guard generation == tailGeneration, let id = conversationID else { return false }
        let requestedLens = lens
        switch frame {
        case .reset:
            tailCoverage = nil; tailFirstOrder = nil
            return false
        case .snapshot(let snapshot):
            do {
                try await admit(snapshot, id: id, lens: requestedLens, transcript: transcript, generation: readerGeneration, streamGeneration: generation, using: service)
                guard generation == tailGeneration, id == conversationID, lens == requestedLens else { return false }
                tailCoverage = snapshot.coverage?.throughSequence
                tailTranscript = transcript
                tailFirstOrder = snapshot.page.items.first?.order
                // A genuinely fresh snapshot resets server subscriptions to timeline.
                // Refresh retained scopes, then reconnect once with this live cursor.
                guard windowState == .current else { return true }
                let held = transcript ? scopeKeys.keys.filter { $0.kind != "timeline" } : []
                for scope in held { await readScope(scope, cursor: nil, notifyTail: false, using: service) }
                if !held.isEmpty { scopeRevision += 1 }
                error = nil
                return true
            } catch { if !Task.isCancelled, generation == tailGeneration { reportReadFailure(error) }; return false }
        case .changes(let changes):
            guard let coverage = tailCoverage, changes.fromSequence == coverage, changes.lens == requestedLens.rawValue,
                  changes.removedKeys.count > 0 || !changes.invalidatedScopes.contains(where: { $0.kind == "timeline" }),
                  changes.status.stoppedWithoutEnding == status?.stoppedWithoutEnding,
                  changes.status.runtimeEpoch == status?.runtimeEpoch else {
                tailCoverage = nil; tailFirstOrder = nil
                return false
            }
            do {
                let sizes = transcript && windowState == .current ? await bodySizes(for: changes.upserts) : [:]
                try Task.checkCancellation()
                guard generation == tailGeneration, id == conversationID, lens == requestedLens, tailCoverage == coverage else { return false }
                if status != changes.status { status = changes.status }
                if !transcript {
                    scopedTranscriptGeneration = nil
                    tailTranscript = false
                    tailCoverage = changes.coverage.throughSequence
                    error = nil
                    followSideReads(id: id, transcript: false, using: service)
                    return true
                }
                let timelineScope = ConversationCursor.Scope(kind: "timeline", key: nil)
                let removed = Set(changes.removedKeys)
                let timeline = changes.scopeChanges.first { $0.scope == timelineScope }
                let leftWindow = Set(timeline?.removedKeys ?? [])
                // Explicitly loaded history before the window keeps its rows.
                func inWindow(_ item: ConversationItem) -> Bool {
                    guard let first = tailFirstOrder, let order = item.order else { return true }
                    return (order.sequence, order.slot) >= (first.sequence, first.slot)
                }
                if windowState != .current {
                    if windowState != .needsSnapshot { deferWindow(changes.upserts) }
                    tailCoverage = changes.coverage.throughSequence
                    followSideReads(id: id, transcript: false, using: service)
                    return true
                }
                var nextScopes = scopeKeys
                for scope in nextScopes.keys { nextScopes[scope]?.subtract(removed) }
                for change in changes.scopeChanges where change.scope == timelineScope || nextScopes[change.scope] != nil {
                    nextScopes[change.scope, default: []].subtract(change.removedKeys)
                    nextScopes[change.scope, default: []].formUnion(change.itemKeys)
                }
                let heldElsewhere = nextScopes.filter { $0.key != timelineScope }.values.reduce(into: Set<String>()) { $0.formUnion($1) }
                let held = nextScopes.values.reduce(into: Set<String>()) { $0.formUnion($1) }
                let scopedDepartures = Set(changes.scopeChanges.filter { $0.scope.kind != "timeline" }.flatMap(\.removedKeys)).subtracting(held)
                // Home removes a refused row only when a resend folds it away.
                let folded = items.filter { removed.contains($0.key) && $0.body?.value?.kind == "prompt_refused" }.compactMap(\.senderMessageId)
                var next = items.filter { !removed.contains($0.key) && !scopedDepartures.contains($0.key) && !(leftWindow.contains($0.key) && inWindow($0) && !heldElsewhere.contains($0.key)) }
                let upserts = Dictionary(changes.upserts.map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
                let admittedKeys = changes.scopeChanges.filter { $0.scope == timelineScope || nextScopes[$0.scope] != nil }.flatMap(\.itemKeys)
                for key in admittedKeys {
                    guard let item = upserts[key] else { continue }
                    if let at = next.firstIndex(where: { $0.key == key }) { next[at] = item; continue }
                    let at = next.firstIndex { other in
                        guard let order = item.order, let otherOrder = other.order else { return false }
                        return (order.sequence, order.slot) < (otherOrder.sequence, otherOrder.slot)
                    } ?? next.count
                    next.insert(item, at: at)
                }
                if (threadMoving || !hasVisibleItem(in: next)) && needsTrim(next, sizes: sizes) {
                    deferWindow(changes.upserts)
                    tailCoverage = changes.coverage.throughSequence
                    followSideReads(id: id, transcript: false, using: service)
                    return true
                }
                scopeKeys = nextScopes
                displayByteSizes.merge(sizes) { _, new in new }
                // A deferred body belongs to its exact reference. Updated inline/deferred
                // values must never keep an earlier expansion on screen.
                for incoming in changes.upserts {
                    if items.first(where: { $0.key == incoming.key })?.body != incoming.body {
                        expandedBodies[incoming.key] = nil
                    }
                }
                settleLiveRow(candidates: changes.upserts, output: changes.status.liveOutput)
                if items != next { items = next }
                currentRemoteKeys.subtract(removed)
                currentRemoteKeys.formUnion(changes.upserts.map(\.key))
                retainDisplay()
                refusalsFolded(folded)
                reconcileItems()
                tailCoverage = changes.coverage.throughSequence
                tailTranscript = true
                transcriptReadFailed = false
                saveDisplay()
                followSideReads(id: id, transcript: true, using: service)
                let invalidated = changes.invalidatedScopes.filter { $0.kind != "timeline" && scopeKeys[$0] != nil }
                for scope in invalidated {
                    await readScope(scope, cursor: nil, notifyTail: false, using: service)
                }
                // Restart after the whole invalidation batch. Restarting after its first
                // read would cancel the task before the remaining scopes refreshed.
                if !invalidated.isEmpty { scopeRevision += 1 }
                error = nil
                return true
            } catch { if !Task.isCancelled, generation == tailGeneration { reportReadFailure(error) }; return false }
        }
    }

    // MARK: Shared admission

    /// One coherent snapshot, from an explicit read or the open tail.
    /// `tailHadSnapshot` is given for an explicit read: whether the open tail had its first
    /// snapshot when the read began.
    private func admit(_ snapshot: ConversationSnapshot, id: String, lens requestedLens: ConversationLens, transcript: Bool, generation: Int, streamGeneration: Int? = nil,
                       tailHadSnapshot: Bool? = nil, using service: any ConversationServing) async throws {
        let sizes = transcript ? await bodySizes(for: snapshot.page.items) : [:]
        #if DEBUG
        await afterBodySizesForTesting?()
        #endif
        try Task.checkCancellation()
        guard generation == readerGeneration, streamGeneration == nil || streamGeneration == tailGeneration,
              id == conversationID, lens == requestedLens else { return }
        // The open tail admitted its first snapshot while this explicit read ran, so this read
        // is older. It must not replace the tail's rows, which later frames build on.
        if tailHadSnapshot == false, tailCoverage != nil { return }
        admitServedLenses(snapshot.supportedLenses)
        guard lens == requestedLens else { return }
        if status != snapshot.status { status = snapshot.status }
        if transcript {
            let following = windowState == .needsSnapshot && reopenAtLatest && !hasVisibleItem(in: items)
            let sameWindow = !following && !replaceHistoryOnSnapshot && loadedConversationID == id && loadedLens == requestedLens
            // Replace the current window; retain explicitly loaded history before it.
            let previous = sameWindow ? items : []
            let keys = Set(snapshot.page.items.map(\.key))
            let nextItems: [ConversationItem]
            let overlap = snapshot.page.items.first.flatMap { first in previous.firstIndex { $0.key == first.key } }
            if let at = overlap {
                nextItems = Array(previous.prefix(at)).filter { !keys.contains($0.key) } + snapshot.page.items
            } else {
                nextItems = snapshot.page.items
            }
            let scopedKeys = scopeKeys.filter { $0.key.kind != "timeline" }.values.reduce(into: Set<String>()) { $0.formUnion($1) }
            var merged = Dictionary(nextItems.map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
            for item in previous where scopedKeys.contains(item.key) && !keys.contains(item.key) { merged[item.key] = item }
            let priorOrder = Dictionary((nextItems + previous.filter { scopedKeys.contains($0.key) && !keys.contains($0.key) }).enumerated().map { ($0.element.key, $0.offset) }, uniquingKeysWith: { first, _ in first })
            let scopedItems = merged.values.sorted {
                if let a = $0.order, let b = $1.order { return (a.sequence, a.slot) < (b.sequence, b.slot) }
                return (priorOrder[$0.key] ?? Int.max) < (priorOrder[$1.key] ?? Int.max)
            }
            if !previous.isEmpty {
                if overlap == nil && !snapshot.page.items.isEmpty && (waitingForTrim || deferredReadSequence > 0 || threadMoving || windowState == .separated) {
                    // A page with no overlap would replace the whole reading window.
                    // Only Latest can cross this gap.
                    if !threadMoving { windowState = .separated; hasNewerHistory = true }
                    deferWindow(snapshot.page.items)
                    return
                }
                if (threadMoving || !hasVisibleItem(in: scopedItems)) && needsTrim(scopedItems, sizes: sizes) {
                    deferWindow(snapshot.page.items)
                    return
                }
                if overlap == nil { historyGeneration += 1; older = snapshot.page.older }
            }
            deferredReadSequence = 0
            windowState = .current
            displayByteSizes.merge(sizes) { _, new in new }
            pageProjectionVersion = snapshot.page.projectionVersion ?? snapshot.page.older?.projectionVersion
            if !sameWindow { visibleRows = [] }
            if !sameWindow { historyGeneration += 1; releaseOversizedBody(); items = []; expandedBodies = [:]; hasNewerHistory = false; replaceHistoryOnSnapshot = false; loadedConversationID = id; loadedLens = requestedLens; older = snapshot.page.older; liveRow = nil; liveTurnKey = nil }
            settleLiveRow(candidates: snapshot.page.items, output: snapshot.status.liveOutput)
            for incoming in snapshot.page.items {
                if items.first(where: { $0.key == incoming.key })?.body != incoming.body {
                    expandedBodies[incoming.key] = nil
                }
            }
            if items != scopedItems { items = scopedItems }
            currentRemoteKeys.formUnion(snapshot.page.items.map(\.key))
            admitHistoryScope(snapshot.page.scope ?? .init(kind: "timeline", key: nil), keys: Set(snapshot.page.items.map(\.key)))
            retainDisplay(openingAtLatest: !sameWindow || previous.isEmpty)
            reconcileItems()
            scopedTranscriptGeneration = generation
            transcriptReadFailed = false
            saveDisplay()
        }
        if !transcript { scopedTranscriptGeneration = nil }
        followSideReads(id: id, transcript: transcript, using: service)
    }

    #if DEBUG
    /// Tests run code here, in the wait between a read's answer and its admission.
    @ObservationIgnored var afterBodySizesForTesting: (@MainActor () async -> Void)?
    #endif

    var hiddenWorkTurn: ConversationStatus.BackgroundWork? {
        guard lens != .full, let work = status?.rest.backgroundWork, work.hiddenInFocus else { return nil }
        return work
    }

    // MARK: Side reads

    // Streaming text and receipts are read beside the rows, as the web reads its live output
    // apart from the transcript. A frame never waits for them, so a slow read cannot hold
    // back later frames, and each read fails alone. One read of each runs at a time, and
    // when it ends it catches up with the newest state, so reads never pile up.
    @ObservationIgnored private var liveTextRead: Task<Void, Never>?
    @ObservationIgnored private var receiptRead: Task<Void, Never>?
    @ObservationIgnored private var receiptsAgain = false
    @ObservationIgnored private var liveTextAgain = false

    private func followSideReads(id: String, transcript: Bool, using service: any ConversationServing) {
        if transcript { followLiveText(id: id, using: service) }
        followReceipts(id: id, using: service)
    }
    /// Waits for the side reads that run now and their catch-up reads, at most four reads.
    /// The explicit read waits, so its caller sees one whole state. The limit keeps a
    /// streaming turn, which starts a new read for each change, from holding it.
    func settleSideReads() async {
        for _ in 0..<4 {
            guard let task = liveTextRead ?? receiptRead else { return }
            await task.value
        }
    }
    private func followLiveText(id: String, using service: any ConversationServing) {
        guard let output = status?.liveOutput else { applyLive(nil, text: nil, id: id); return }
        // A new message's output: the recorded row replaced the earlier text.
        if liveRow != nil, liveConversationID != id || liveReference?.version != output.reference.version { liveRow = nil }
        // A read runs already: it reads again when it ends, for the chat on screen then.
        guard liveTextRead == nil else { liveTextAgain = true; return }
        guard !(id == liveConversationID && output.reference == liveReference && liveRow != nil) else { return }
        let generation = readerGeneration
        liveTextRead = Task { [weak self] in
            let text = try? await service.conversationLiveText(id, reference: output.reference)
            guard let self else { return }
            self.liveTextRead = nil
            let again = self.liveTextAgain
            self.liveTextAgain = false
            guard generation == self.readerGeneration, id == self.conversationID, let current = self.status?.liveOutput else {
                // Another chat or lens asked while this read ran.
                if again, let current = self.conversationID { self.followLiveText(id: current, using: service) }
                return
            }
            // Text read for an earlier length of the same message is still its start.
            if let text, current.reference.version == output.reference.version { self.applyLive(output, text: text, id: id) }
            // The output moved on while this read ran: read its newest text. A failed read of
            // an unchanged output waits for the next frame.
            if again || current.reference != output.reference { self.followLiveText(id: id, using: service) }
        }
    }
    private func followReceipts(id: String, using service: any ConversationServing) {
        guard receiptRead == nil else { receiptsAgain = true; return }
        let ids = Array(outgoing.map(\.id).suffix(64))
        guard !ids.isEmpty else { return }
        let generation = readerGeneration
        receiptRead = Task { [weak self] in
            let receipts = (try? await service.conversationReceipts(id, messageIDs: ids)) ?? []
            guard let self else { return }
            self.receiptRead = nil
            if generation == self.readerGeneration, id == self.conversationID { self.applyReceipts(receipts) }
            if self.receiptsAgain, let current = self.conversationID {
                self.receiptsAgain = false
                self.followReceipts(id: current, using: service)
            }
        }
    }

    /// A recorded reply that replaces the streamed one keeps the streamed row's identity.
    private func settleLiveRow(candidates: [ConversationItem], output: ConversationLiveOutput?) {
        if let liveRow, output?.reference.version != liveRow.id.replacingOccurrences(of: "live:", with: "", options: .anchored),
           let settled = candidates.last(where: { incoming in
               incoming.turnKey == liveTurnKey && incoming.body?.value?.kind == "agent_message" && !items.contains(where: { $0.key == incoming.key })
           }) {
            retryAliases[settled.id] = liveRow.id
        }
    }

    private func reconcileItems() {
        let received = Set(items.compactMap(\.senderMessageId))
        let local = Set(outgoing.map(\.id))
        settle(items.filter { $0.body?.value?.kind == "prompt" }.compactMap(\.senderMessageId).filter { local.contains($0) })
        outgoing.removeAll { message in
            guard received.contains(message.id) else { return false }
            // A refusal remains retryable even after its server row arrives.
            let delivered = items.first(where: { $0.senderMessageId == message.id })?.body?.value?.kind == "prompt"
            if delivered {
                outgoingText[message.id] = nil
                if !message.attachments.isEmpty { outgoingAttachments[message.id] = message.attachments }
            }
            return delivered
        }
        for item in items {
            guard let senderID = item.senderMessageId else { continue }
            switch item.body?.value?.kind {
            case "prompt_refused":
                let body = item.body?.value
                refusedLater(senderID, note: "Not delivered · " + (body?.refusalDetail ?? ConversationDelivery.refusalText(body?.reason)),
                    sequence: item.sourceSequence)
                setNote(senderID, "Not delivered", retryable: true)
            case "prompt_discarded": setNote(senderID, "Not delivered · no longer applicable")
            default: break
            }
        }
    }

    private func applyLive(_ output: ConversationLiveOutput?, text liveText: String?, id: String) {
        if let output, let liveText, !liveText.isEmpty {
            liveConversationID = id
            liveReference = output.reference
            liveTurnKey = output.turnKey
            let identity = "live:" + output.reference.version
            let row = ConversationRow(id: identity, text: liveText, own: false, note: nil)
            if liveRow != row { liveRow = row }
        } else { liveRow = nil; liveTurnKey = nil; liveReference = nil }
    }

    private func applyReceipts(_ receipts: [ConversationReceipt]) {
        settle(receipts.filter { $0.fate == "prompt" }.map(\.senderMessageId))
        for receipt in receipts {
            switch receipt.fate {
            case "prompt": setNote(receipt.senderMessageId, nil)
            case "prompt_uncertain": setNote(receipt.senderMessageId, ConversationDelivery.unconfirmedNote)
            case "prompt_refused":
                refusedLater(receipt.senderMessageId, note: "Not delivered", sequence: receipt.sourceSequence)
                setNote(receipt.senderMessageId, "Not delivered", retryable: true)
            case "prompt_discarded": setNote(receipt.senderMessageId, "Not delivered · no longer applicable")
            default: break
            }
        }
    }
    private func refusalsFolded(_ senderIDs: [String]) {
        guard let api = persistenceAPI, !senderIDs.isEmpty else { return }
        let server = LocalStore.server(api.baseURL)
        let dropped = senderIDs.filter { (try? outgoingStore.outgoing.dropFoldedRefusal(server: server, id: $0)) == true }
        guard !dropped.isEmpty else { return }
        supersededIDs.formUnion(dropped)
        syncOutbox()
    }
    /// Home answers at acceptance, so a refusal usually arrives after the outbox settled the
    /// message as sent. It fails again with the refusal, which keeps Try Again working.
    private func refusedLater(_ senderID: String, note: String, sequence: Int?) {
        if let sequence { refusedSequences[senderID] = sequence }
        guard let api = persistenceAPI else { return }
        let server = LocalStore.server(api.baseURL)
        guard (try? outgoingStore.outgoing.reopenRefused(server: server, id: senderID, note: note)) == true else { return }
        if let work = try? outgoingStore.outgoing.work(server: server, id: senderID),
           work.rejectedPhotoDraft?.id == draftKey,
           (try? outgoingStore.outgoing.captureDraft(server: server, id: draftKey))?.text?.updated == work.completed {
            reloadDraft()
            sendFailure = note
        }
        syncOutbox()
    }
    func scopeHasOlder(_ item: ConversationItem) -> Bool {
        item.historyScope.flatMap { scopeOlder[$0] } != nil
    }
    func toggleScope(_ item: ConversationItem, using service: any ConversationServing) async {
        guard let scope = item.historyScope else { return }
        if expandedScopes.contains(scope) { expandedScopes.remove(scope) }
        else { expandedScopes.insert(scope); await loadScope(item, using: service) }
    }
    /// Full needs each visible head's bounded scope, not a copy of the whole history.
    func loadScope(_ item: ConversationItem, using service: any ConversationServing) async {
        guard scopeReaderReady, let scope = item.historyScope, scopeKeys[scope] == nil else { return }
        await readScope(scope, cursor: nil, using: service)
    }
    func loadEarlierScope(_ item: ConversationItem, using service: any ConversationServing) async {
        guard let scope = item.historyScope, let cursor = scopeOlder[scope] else { return }
        await readScope(scope, cursor: cursor, using: service)
    }
    private func readScope(_ scope: ConversationCursor.Scope, cursor: ConversationCursor?, notifyTail: Bool = true, using service: any ConversationServing) async {
        guard scopeReaderReady, let id = conversationID, !loadingScopes.contains(scope),
              lens == .full || scope.kind == "turn" else { return }
        let generation = readerGeneration, history = historyGeneration, requestedLens = lens
        let beforeRead = Dictionary(items.map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
        loadingScopes.insert(scope)
        defer { if generation == readerGeneration { loadingScopes.remove(scope) } }
        do {
            let page: ConversationPage
            if let cursor { page = try await service.conversationPage(id, cursor: cursor) }
            else { page = try await service.conversationScope(id, lens: requestedLens, scope: scope) }
            let sizes = await bodySizes(for: page.items)
            try await waitForRest(generation: generation)
            guard !Task.isCancelled, generation == readerGeneration, history == historyGeneration,
                  id == conversationID, requestedLens == lens else { return }
            var map = Dictionary(items.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
            var removed = Set<String>()
            if cursor == nil, let previous = scopeKeys[scope] {
                let elsewhere = scopeKeys.filter { $0.key != scope }.values.reduce(into: Set<String>()) { $0.formUnion($1) }
                let fresh = Set(page.items.map(\.key))
                removed = previous.subtracting(fresh).subtracting(elsewhere)
                for key in removed { map[key] = nil }
            }
            for item in page.items {
                // A tail change received during this HTTP read wins over its older page.
                guard map[item.key] == beforeRead[item.key] else { continue }
                if map[item.key]?.body != item.body { removed.insert(item.key) }
                map[item.key] = item
            }
            let next = map.values.sorted { ($0.order?.sequence ?? 0, $0.order?.slot ?? 0) < ($1.order?.sequence ?? 0, $1.order?.slot ?? 0) }
            guard hasVisibleItem(in: next) || !needsTrim(next, sizes: sizes) else { return }
            displayByteSizes.merge(sizes) { _, new in new }
            for key in removed { expandedBodies[key] = nil }
            items = next
            if cursor == nil { scopeKeys[scope] = [] }
            scopeKeys[scope, default: []].formUnion(page.items.map(\.key))
            scopeOlder[scope] = page.older
            if let key = scope.key { bodyErrors[key] = nil }
            admitHistoryScope(scope, keys: Set(page.items.map(\.key)))
            retainDisplay()
            reconcileItems()
            if notifyTail { scopeRevision += 1 }
        } catch {
            if !Task.isCancelled, generation == readerGeneration, let key = scope.key {
                bodyErrors[key] = ServerReadFailure.note(error) ?? "This history did not load. Try again."
            }
        }
    }
    func loadOlder(using service: any ConversationServing, beforeInsert: () -> Void = {}) async {
        guard !loadingOlder, let id = conversationID, let cursor = older else { return }
        let generation = readerGeneration
        let history = historyGeneration
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page = try await service.conversationPage(id, cursor: cursor)
            let sizes = await bodySizes(for: page.items)
            try await waitForRest(generation: generation)
            guard generation == readerGeneration, history == historyGeneration, cursor.lens == lens.rawValue, id == conversationID else { return }
            let keys = Set(items.map(\.key))
            let earlier = page.items.filter { !keys.contains($0.key) }
            guard hasVisibleItem(in: items) || !needsTrim(earlier + items, sizes: sizes) else { return }
            displayByteSizes.merge(sizes) { _, new in new }
            if !earlier.isEmpty { beforeInsert() }
            items.insert(contentsOf: earlier, at: 0)
            older = page.older
            pageProjectionVersion = page.projectionVersion ?? cursor.projectionVersion
            currentRemoteKeys.formUnion(page.items.map(\.key))
            admitHistoryScope(page.scope ?? cursor.scope, keys: Set(page.items.map(\.key)))
            retainDisplay()
            if !earlier.isEmpty { olderPageRevision += 1 }
            saveDisplay()
        } catch { if !Task.isCancelled, generation == readerGeneration, history == historyGeneration { reportReadFailure(error) } }
    }
    /// Titles of the Tickets this conversation names, read once each. A Ticket the server no
    /// longer has reads as deleted. The navigation's own Ticket titles come first, so most
    /// rows never read at all.
    enum TicketTitle: Equatable { case title(String), deleted }
    private(set) var ticketTitles: [String: TicketTitle] = [:]
    @ObservationIgnored private var ticketTitleReads: Set<String> = []

    func readTicketTitle(_ id: String, using client: APIClient) async {
        guard ticketTitles[id] == nil, ticketTitleReads.insert(id).inserted else { return }
        do {
            ticketTitles[id] = .title(try await client.ticket(id).title)
        } catch let error as APIError where error.status == 404 {
            ticketTitles[id] = .deleted
        } catch {
            // A later appearance reads again.
            ticketTitleReads.remove(id)
        }
    }

    func loadBody(_ item: ConversationItem, using service: any ConversationServing) async {
        guard let id = conversationID, let reference = item.body?.reference else { return }
        let generation = readerGeneration
        let requestedLens = lens
        do {
            let body = try await service.conversationBody(id, reference: reference)
            guard !Task.isCancelled, generation == readerGeneration, id == conversationID, requestedLens == lens,
                  items.contains(where: { $0.key == item.key && $0.body?.reference == reference }) else { return }
            let bytes = await Task.detached(priority: .utility) { try? JSONEncoder().encode(body).count }.value
            try await waitForRest(generation: generation)
            guard generation == readerGeneration, id == conversationID, requestedLens == lens,
                  items.contains(where: { $0.key == item.key && $0.body?.reference == reference }) else { return }
            guard let bytes, bytes <= ConversationRetention.oversizedBodyLimit else {
                let message = "Message is too large. Open it on the web."
                bodyErrors[item.key] = message
                error = message
                return
            }
            if bytes > ConversationRetention.inlineByteLimit {
                guard visibleRows.contains(item.key) else { return }
                if let previous = oversizedBodyKey, previous != item.key {
                    releaseOversizedBody()
                }
                oversizedBodyKey = item.key
            }
            bodyErrors[item.key] = nil
            displayByteSizes["expanded:" + item.key] = (body, bytes)
            expandedBodies[item.key] = body
            retainDisplay()
        } catch { if !Task.isCancelled, generation == readerGeneration { reportReadFailure(error) } }
    }
    @discardableResult func send(to owner: ConversationOwner, using service: any ConversationServing) async -> Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sending, !preparingPhoto, !text.isEmpty || !attachments.isEmpty else { return false }
        sendFailure = nil
        let generation = readerGeneration
        let content: [ConversationSend.Piece]
        do { content = try await preparedContent() }
        catch is CancellationError { return false }
        catch { self.error = error.localizedDescription; return false }
        guard generation == readerGeneration else { return false }
        if let api = persistenceAPI {
            let id = UUID().uuidString
            var message = ConversationSend(conversationId: conversationID, content: content,
                senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
            configureIntent(&message)
            let work = PendingWork(id: id, created: .now, kind: .message, owner: owner, message: message)
            do {
                let server = LocalStore.server(api.baseURL)
                let capture = try LocalStore.shared.outgoing.captureDraft(server: server, id: draftKey)
                try LocalStore.shared.outgoing.enqueue(work, server: server, capturedDraft: capture)
                restoring = true; draft = ""; attachments = []; restoring = false
                clearedMessageDrafts[id] = (composerRevision, draftKey)
                syncOutbox()
                Task { await Outbox.shared.drain(api: api); syncOutbox() }
                return true
            } catch { self.error = "Message is still in the composer: \(error.localizedDescription)"; return false }
        }
        let id = UUID().uuidString
        outgoing.append(Outgoing(id: id, text: text, attachments: attachments))
        outgoingText[id] = text
        outgoingAttachments[id] = attachments
        let originalDraft = draft
        attachments = []
        draft = ""
        return await deliver(id: id, text: text, to: owner, using: service,
            rejectedDraft: (originalDraft, composerRevision))
    }

    func retry(_ id: String, to owner: ConversationOwner, using service: any ConversationServing) async {
        if let api = persistenceAPI {
            sendFailure = nil
            await retrySaved(id, api: api)
            syncOutbox()
            return
        }
        guard !sending, let at = outgoing.firstIndex(where: { $0.id == id && $0.retryable }) else { return }
        let old = outgoing[at]
        // In-memory attempts already captured prepared bytes at their original send.
        let prepared = outgoingAttachments[id] ?? old.attachments
        // An explicitly refused attempt has a terminal server identity. A new attempt
        // keeps the same visual identity but gets its own delivery receipt.
        let next = UUID().uuidString
        retryAliases[next] = retryAliases[id] ?? id
        supersededIDs.insert(id)
        outgoingText[next] = outgoingText.removeValue(forKey: id)
        outgoingAttachments.removeValue(forKey: id)
        outgoingAttachments[next] = prepared
        items.removeAll { $0.senderMessageId == id }
        outgoing[at] = Outgoing(id: next, text: old.text, attachments: prepared)
        _ = await deliver(id: next, text: outgoingText[next] ?? old.text, to: owner, using: service)
    }

    private func deliver(id: String, text: String, to owner: ConversationOwner, using service: any ConversationServing,
                         rejectedDraft: (text: String, revision: Int)? = nil) async -> Bool {
        sending = true
        defer { sending = false }
        var message = ConversationSend(conversationId: conversationID, content: (text.isEmpty ? [] : [.init(text: text)]) + (outgoingAttachments[id] ?? []), senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
        configureIntent(&message)
        let generation = readerGeneration
        do {
            let result = try await service.sendConversation(owner, message: message)
            guard generation == readerGeneration else { return false }
            if let newID = result.conversationId { conversationID = newID }
            return applyDelivery(result, id: id)
        } catch let error as APIError where error.status == 422 && message.content.contains(where: { $0.piece == "image" }) {
            guard generation == readerGeneration else { return false }
            setNote(id, "Not sent · " + error.message, retryable: true)
            if let rejectedDraft, composerRevision == rejectedDraft.revision {
                draft = rejectedDraft.text
                attachments = message.content.filter { $0.piece != "text" }
            }
            self.error = error.message
        } catch let error as URLError where [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost].contains(error.code) {
            guard generation == readerGeneration else { return false }
            setNote(id, "Not sent", retryable: true)
        } catch {
            guard generation == readerGeneration else { return false }
            // Timeout or a lost response does not prove the server rejected it.
            setNote(id, nil)
        }
        return false
    }
    private func applyDelivery(_ result: ConversationDelivery, id: String) -> Bool {
            switch result.fate {
            case "accepted", "recorded", "started", "injected", "queued": setNote(id, nil); return true
            case "suppressed": setNote(id, "Not delivered · \(result.reason ?? "no longer applicable")")
            case "refused": setNote(id, "Not delivered · \(ConversationDelivery.refusalText(result.refusalReason))", retryable: true)
            // Uncertain, or a fate this build does not know: never resent, never shown as delivered.
            default: setNote(id, ConversationDelivery.unconfirmedNote)
            }
        return false
    }
    private func setNote(_ id: String, _ note: String?, retryable: Bool = false) {
        if let at = outgoing.firstIndex(where: { $0.id == id }) {
            outgoing[at].note = note
            outgoing[at].retryable = retryable
        }
    }
}
