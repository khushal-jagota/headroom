import Foundation
import Observation

/// The app session owns unfinished edits and reads shared accepted holder-page data.
/// Page writes stay outside the message outbox: no automatic replay.
@MainActor @Observable final class PageSession {
    static func holder(_ holder: PageHolder, api: APIClient, resources: ResourceOwner? = nil) -> PageSession {
        PageSession(holder: holder, api: api, resources: resources)
    }
    let id: String
    let holder: PageHolder
    var holderPage: HolderPage? { holderHandle.value }
    var page: PageJSON? { holderPage?.page }
    var revision: Int { holderPage?.pageRevision ?? 0 }
    var statusDate: String? { readings?.statusDate }
    var hasContent: Bool { holderPage != nil }
    /// A holder page's parts, as one answer. Views read it often, so it is kept until a part changes.
    var readings: PageReadings? {
        let handles = [readingsHandle] + partHandles
        let key = handles.map { $0.entry.publication } + [page?["blocks"].array.count ?? -1, revision]
        if let merged, merged.key == key { return merged.value }
        let value = PageChartPresentation.mergeParts(handles.map(\.value), datasets: PageChartPresentation.chartDatasets(page?["blocks"].array ?? []))
        merged = (key, value)
        return value
    }
    /// Moves whenever the page or its readings do, so a chart can keep what it works out from them.
    var chartKey: [Int] {
        [holderHandle.entry.publication] + ([readingsHandle] + partHandles).map { $0.entry.publication } + [revision]
    }
    /// Retain the last accepted projection while its document advances or a refresh fails.
    /// Holder readings are unversioned, and the resource owner marks every unversioned
    /// read stale, so for them only a failed read counts.
    var readingsAreStale: Bool {
        guard let readings else { return false }
        let readFailed = readingsHandle.entry.versioned ? readingsHandle.isStale : readingsHandle.failure != nil
        return readings.revision < revision || readFailed || readingsHandle.error != nil
    }
    private(set) var busy = false
    var readError: String? { holderHandle.error ?? readingsHandle.error }
    var saveError: String?
    private var pendingPatch: PageJSON?
    private var preparePatch: (() async throws -> PageJSON)?
    var hasPendingEdit: Bool { pendingPatch != nil || preparePatch != nil }
    var hasUnfinishedEdits: Bool {
        busy || hasPendingEdit || manualEditors.values.contains { $0.pending != nil || $0.busy }
    }
    private var api: APIClient
    let resources: ResourceOwner
    private let holderHandle: ResourceHandle<HolderPage>
    private let readingsHandle: ResourceHandle<PageReadings>
    /// The other parts of a holder page's charts read. They follow part 0, so a switch draws at once.
    private var partHandles: [ResourceHandle<PageReadings>] = []
    @ObservationIgnored private var merged: (key: [Int], value: PageReadings?)?
    private var mounted = 0
    var preferences: [String: PageChartPreference] = [:]
    private var manualEditors: [String: PageManualEditor] = [:]
    init(holder: PageHolder, api: APIClient, resources: ResourceOwner? = nil) {
        self.id = holder.id ?? "chief"; self.api = api; self.holder = holder
        let resources = resources ?? ResourceOwner(api: api); self.resources = resources
        holderHandle = resources.handle(PageResources.holder(holder))
        readingsHandle = resources.handle(PageResources.holderReadings(holder, part: 0))
    }
    func acquire() {
        mounted += 1
        holderHandle.acquire(); readingsHandle.acquire(); partHandles.forEach { $0.acquire() }
    }
    func release() {
        guard mounted > 0 else { return }; mounted -= 1
        holderHandle.release(); readingsHandle.release(); partHandles.forEach { $0.release() }
    }
    func follow() async {
        acquire(); defer { release() }
        await refresh()
        do { try await Task.sleep(for: .seconds(365 * 24 * 60 * 60)) } catch { }
    }
    var baseURL: URL { api.baseURL }
    var nextRefreshAt: Double? { readings?.nextRefreshAt }
    func preference(_ id: String) -> PageChartPreference { preferences[id] ?? .init() }
    func remember(_ id: String, _ preference: PageChartPreference) { preferences[id] = preference }
    func manual(_ block: PageJSON) -> PageManualEditor {
        let key = block["measure_id"].text
        if let editor = manualEditors[key] { return editor }
        let editor = PageManualEditor(measureID: key, cumulative: block["manual"]["model"].text == "cumulative_target", api: api, onWrite: { [resources] in
            resources.invalidate { $0.contains("/page/readings") || $0.hasPrefix("/api/measures/") || $0 == PageResources.headlines.key }
        })
        manualEditors[key] = editor; return editor
    }
    func refresh() async {
        async let detail: () = holderHandle.refresh()
        async let observations: () = readingsHandle.refresh()
        _ = await (detail, observations)
        // Let the first view draw, then read the rest of the page.
        await Task.yield()
        await refreshParts()
    }
    /// For content whose page already holds the first reads: waits for any that have no answer
    /// yet, a read still running included, and then reads the other chart parts.
    func readAfterFirst() async {
        let holder = holderHandle, readings = readingsHandle
        await withTaskGroup(of: Void.self) { group in
            if !holder.answered { group.addTask { await holder.refresh() } }
            if !readings.answered { group.addTask { await readings.refresh() } }
        }
        await Task.yield()
        await refreshParts()
    }
    func refreshParts() async {
        addParts()
        for handle in partHandles { await handle.refresh() }
    }
    private func addParts() {
        guard let count = readingsHandle.value?.parts, partHandles.count < count - 1 else { return }
        for part in partHandles.count + 1 ..< count {
            let handle = resources.handle(PageResources.holderReadings(holder, part: part))
            if mounted > 0 { handle.acquire() }
            partHandles.append(handle)
        }
    }
    func updateBlock(_ id: String, revision: Int? = nil, update: @escaping (PageJSON) -> PageJSON) async {
        guard !busy, !hasPendingEdit else { return }
        preparePatch = { [self] in
            let accepted = try await api.holderPage(holder)
            guard let page = accepted.page else { throw APIError(status: 0, message: "This page no longer exists. Refresh before editing.") }
            var found = false
            let blocks = PagePresentation.updateBlock(page["blocks"].array, id: id) { found = true; return update($0) }
            guard found else { throw APIError(status: 0, message: "This block no longer exists. Refresh the page before another edit.") }
            return .object(["page": page.setting("blocks", .array(blocks)), "expected_revision": .number(Double(revision ?? accepted.pageRevision))])
        }
        await retry()
    }
    private func submitPending() async throws {
        if pendingPatch == nil, let preparePatch { pendingPatch = try await preparePatch(); self.preparePatch = nil }
        guard let patch = pendingPatch else { return }
        let next = try await api.saveHolderPage(holder, patch: patch)
        if next.pageRevision >= revision { holderHandle.accept(next) }
        pendingPatch = nil; saveError = nil
        resources.invalidate([PageResources.headlines.key, holderHandle.key, readingsHandle.key] + partHandles.map(\.key))
        // Read failure after acceptance must never become Retry save.
        await refresh()
    }
    func retry() async {
        guard !busy else { return }; busy = true; defer { busy = false }
        do { try await submitPending() } catch { saveError = error.localizedDescription }
    }
    func discard() async { guard !busy else { return }; pendingPatch = nil; preparePatch = nil; saveError = nil; await refresh() }
}

/// AppStore owns this object across route and document recreation. Clean previous
/// selections disappear immediately; unfinished edits stay until Save or discard.
@MainActor @Observable final class PageSessionRoute {
    private var sessions: [String: PageSession] = [:]
    private var selected: String?
    func holder(_ holder: PageHolder, api: APIClient, resources: ResourceOwner) -> PageSession {
        resolve("holder:" + holder.pagePath, api: api) { PageSession.holder(holder, api: api, resources: resources) }
    }
    private func resolve(_ id: String, api: APIClient, create: () -> PageSession) -> PageSession {
        let key = LocalStore.server(api.baseURL) + ":" + id
        selected = key
        let session = sessions[key] ?? create()
        sessions[key] = session
        prune()
        return session
    }
    var unfinishedKeys: [String] { sessions.keys.filter { sessions[$0]?.hasUnfinishedEdits == true }.sorted() }
    var retainedCount: Int { sessions.count }
    func prune() { sessions = sessions.filter { $0.key == selected || $0.value.hasUnfinishedEdits } }
}

struct PageChartPreference: Equatable { var range = "month"; var expanded = false }

@MainActor @Observable final class PageManualEditor {
    let measureID: String
    let cumulative: Bool
    private let api: APIClient
    private let onWrite: @MainActor () -> Void
    private(set) var state: PageManualState?
    private(set) var busy = false
    private(set) var pending: PageManualCommand?
    private(set) var conflicted = false
    private var preflightPrepared = false
    var error: String?
    private var selectedDate: String?
    private var readGeneration = 0
    private(set) var history: [String: PageJSON] = [:]
    init(measureID: String, cumulative: Bool, api: APIClient, onWrite: @escaping @MainActor () -> Void = {}) { self.measureID = measureID; self.cumulative = cumulative; self.api = api; self.onWrite = onWrite }
    func accept(_ next: PageManualState, date: String? = nil) {
        guard next.measureId == measureID, date == nil || next.date == date,
              next.definitionRevision >= (state?.definitionRevision ?? -1), next.writeRevision >= (state?.writeRevision ?? -1) else { return }
        state = next
        if selectedDate == nil || cumulative { selectedDate = next.date }
        history[next.date] = .object(["measure_id": .string(measureID), "date": .string(next.date), "value": next.observation?["value"] ?? .null, "status": .string(next.observation == nil ? "missing_input" : "value")])
    }
    func refresh(date: String? = nil) async {
        guard !busy, pending == nil else { return }
        readGeneration += 1; let generation = readGeneration
        do {
            let requested = cumulative ? nil : date ?? selectedDate
            let next = try await api.manualState(measureID, date: requested)
            guard generation == readGeneration else { return }
            accept(next, date: requested)
            if let date { selectedDate = date }
            error = nil
        } catch { if !Task.isCancelled { self.error = ServerReadFailure.note(error) } }
    }
    func write(delta: Double) async {
        guard !busy, pending == nil, let state else { return }
        busy = true; defer { busy = false }
        readGeneration += 1
        // Own the command before the cumulative current-date read suspends.
        pending = PageManualCommand(requestId: UUID().uuidString, date: state.date, expectedDefinitionRevision: state.definitionRevision, basis: cumulative ? "latest" : "date", operation: "increment", delta: delta)
        do {
            preflightPrepared = !cumulative
            try await submit()
        } catch { await failed(error) }
    }
    private func submit() async throws {
        if !preflightPrepared, pending != nil {
            pending?.date = try await api.manualState(measureID).currentDate
            preflightPrepared = true
        }
        guard let pending else { return }
        let result = try await api.writeManual(measureID, command: pending)
        accept(result.state, date: result.receipt["date"].string)
        onWrite()
        self.pending = nil; conflicted = false; error = nil
    }
    private func failed(_ failure: Error) async {
        conflicted = (failure as? APIError)?.status == 409
        error = conflicted ? "This reading changed. Discard edit to use the accepted value, or edit again." : failure.localizedDescription
        if conflicted, let next = try? await api.manualState(measureID, date: cumulative ? nil : pending?.date) { accept(next) }
    }
    func retry() async {
        guard !busy, !conflicted else { return }; busy = true; defer { busy = false }
        do { try await submit() } catch { await failed(error) }
    }
    func discard() async { guard !busy else { return }; pending = nil; conflicted = false; await refresh() }
}
