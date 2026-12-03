import Foundation
import XCTest
@testable import Panels

/// The shared skips and the two passes, as the web keeps them (web/tests/review-skips.test.ts).
/// Pure checks of the list and the rule the server shares, the store over the phone's store,
/// then the session over a fake server and a fake read of the end of the queue. No SwiftUI.
final class ReviewSkipsTests: XCTestCase {
    private let proposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalRevision: 1)
    private func message(_ conversation: String, owner: String = "a", since: Double = 2, latest: Int?) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "message", title: "A", waitingSince: since, conversationId: conversation, ownerKind: "ticket", ownerId: owner)
        item.latestOwnerMessageSequence = latest
        return item
    }
    private func ask(_ conversation: String, since: Double) -> ReviewItem {
        ReviewItem(reviewItemType: "ask", title: "M", waitingSince: since, conversationId: conversation, ownerKind: "manager", ownerId: "m")
    }
    private let ticketA = RecordKey(kind: "ticket", id: "a")

    /// Risk: a skip ends too early or too late. It ends only when its own card shows a newer
    /// part; a lost part or an older view never ends it; and the phone skips per card.
    func testASkipEndsOnlyWhenItsCardGainsSomething() {
        let read = message("a-c", latest: 5)
        var list = ReviewSkipList().skipping(proposal, at: 1, whole: false).skipping(read, at: 2, whole: true)
        XCTAssertTrue(list.isSkipped(proposal)); XCTAssertTrue(list.isSkipped(read))
        // A newer proposal revision, a newer message and a new conversation are new.
        let revised = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalRevision: 2)
        XCTAssertFalse(list.isSkipped(revised))
        XCTAssertFalse(list.isSkipped(message("a-c", latest: 6)))
        XCTAssertFalse(list.isSkipped(message("a-other", latest: 1)))
        // Per card: the Ticket's new message leaves its skipped proposal skipped.
        XCTAssertTrue(list.isSkipped(proposal))
        // An older view of the same card is no change.
        XCTAssertTrue(list.isSkipped(message("a-c", latest: 4)))
        let older = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 0.5, proposalRevision: 1)
        XCTAssertTrue(list.isSkipped(older))
        // A message the view gave no sequence for: a later known sequence is new.
        list = list.skipping(message("a-n", latest: nil), at: 3, whole: true)
        XCTAssertTrue(list.isSkipped(message("a-n", latest: nil)))
        XCTAssertFalse(list.isSkipped(message("a-n", latest: 1)))
        // An ask raised later is new.
        let asked = ReviewSkipList().skipping(ask("m-c", since: 10), at: 1, whole: true)
        XCTAssertTrue(asked.isSkipped(ask("m-c", since: 10)))
        XCTAssertFalse(asked.isSkipped(ask("m-c", since: 11)))
        // A skip made from an older view keeps the newer parts.
        let merged = ReviewSkipList().skipping(message("a-c", latest: 9), at: 1, whole: true).skipping(message("a-c", latest: 3), at: 2, whole: true)
        XCTAssertTrue(merged.isSkipped(message("a-c", latest: 9)))
        let revisedSkip = ReviewSkipList().skipping(revised, at: 1, whole: true).skipping(proposal, at: 2, whole: true)
        XCTAssertTrue(revisedSkip.isSkipped(revised))
        // Two skips merge as the server merges them, in either order: two proposals at one
        // place keep the larger identity, and a tie in time keeps `whole` from either.
        let spec = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "spec", title: "A", waitingSince: 1, proposalRevision: 1)
        let left = ReviewSkipList.Entry(marks: ReviewSkipMarks(proposal), at: 5, whole: false)
        let right = ReviewSkipList.Entry(marks: ReviewSkipMarks(spec), at: 5, whole: true)
        XCTAssertEqual(left.merged(right), right.merged(left))
        XCTAssertEqual(left.merged(right).marks.proposal?.identity, max(proposal.id, spec.id))
        XCTAssertTrue(left.merged(right).whole)
        XCTAssertFalse(left.merged(ReviewSkipList.Entry(marks: right.marks, at: 4, whole: true)).whole, "The later skip decides")
    }

    /// Risk: the phone and the server disagree on the rule. The cases the server and web tests
    /// run (server/review_skips/skip_rule_cases.json), read through the wire format and merged
    /// in both orders. The phone splits a card into one card per part.
    func testTheSharedSkipRuleCases() throws {
        struct Card: Decodable { let marks: ReviewSkipMarks.Wire; let skipped: Bool }
        struct Case: Decodable { let name: String; let skips: [ReviewSkipMarks.Wire]; let cards: [Card] }
        struct Cases: Decodable { let cases: [Case] }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../server/review_skips/skip_rule_cases.json").standardizedFileURL
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url)).cases
        XCTAssertFalse(cases.isEmpty)
        for rule in cases {
            let skips = try rule.skips.map { try XCTUnwrap($0.marks, rule.name) }
            for order in [skips, Array(skips.reversed())] {
                let merged = order.reduce(ReviewSkipMarks()) { $0.merged($1) }
                for card in rule.cards {
                    let marks = try XCTUnwrap(card.marks.marks, rule.name)
                    var parts: [ReviewItem] = []
                    if let held = marks.proposal {
                        parts.append(ReviewItem(reviewItemType: "proposal", ticketId: "t", field: "f", title: "T", waitingSince: held.waitingSince, proposalRevision: held.revision))
                    }
                    for (conversation, message) in marks.messages {
                        var item = ReviewItem(reviewItemType: "message", title: "M", waitingSince: 0, conversationId: conversation)
                        item.latestOwnerMessageSequence = message.sequence
                        parts.append(item)
                    }
                    for (conversation, raised) in marks.asks {
                        parts.append(ReviewItem(reviewItemType: "ask", title: "A", waitingSince: raised, conversationId: conversation))
                    }
                    XCTAssertEqual(parts.allSatisfy(merged.covers), card.skipped, rule.name)
                }
            }
        }
    }

    /// Risk: the server counts or orders the wrong entries, or one send passes the server's
    /// limit. Known entries count when every card is skipped, unknown ones as they were
    /// skipped; the cap keeps the entries the phone has seen first, then the newest.
    func testSkippedKeysAndTheLimit() {
        let other = message("chief", owner: "x", latest: 1)
        let list = ReviewSkipList().skipping(proposal, at: 1, whole: false).skipping(other, at: 2, whole: true)
        let x = other.historyKey
        XCTAssertEqual(list.applyingKeys(known: [:]), [x], "Unknown entries count as they were skipped")
        XCTAssertEqual(list.applyingKeys(known: [ticketA: [proposal]]), [ticketA, x], "The Ticket's other card has gone")
        XCTAssertEqual(list.applyingKeys(known: [ticketA: [proposal, message("a-c", latest: 1)]]), [x])
        XCTAssertEqual(list.applyingKeys(known: [x: [message("chief", owner: "x", latest: 2)]]), [], "A changed card is not skipped")

        var many = ReviewSkipList()
        for index in 0..<4 { many = many.skipping(message("c\(index)", owner: "t\(index)", latest: 1), at: Double(index), whole: true) }
        let seen: Set<RecordKey> = [RecordKey(kind: "ticket", id: "t0")]
        XCTAssertEqual(Set(many.limited(seen: seen, to: 2).keys.map(\.id)), ["t0", "t3"])
    }

    /// Risk: the skips an earlier build kept on the phone are lost, a skip made offline is
    /// lost or never sent, or a refused skip is sent forever. The old list waits to be sent and
    /// then goes; a skip waits through a relaunch until a send reaches the server; a refusal drops it.
    @MainActor func testTheOldListAndOfflineSkipsWaitUntilTheServerHasThem() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let local = LocalStore(url: directory.appendingPathComponent("skips.store"))
        let server = Saved()
        server.offline = true
        let send: ReviewSkipStore.Send = { try await server.answer($0) }
        // A row that does not read costs only itself; a part the old build left out reads as none.
        let rows = """
        {"version":1,"entries":[{"kind":"ticket","id":"a","entry":{"marks":{"asks":{"c":4}},"at":1,"whole":true}},
        {"kind":"ticket","id":"b","entry":{"marks":"bad","at":1,"whole":true}}]}
        """
        try local.put(server: "https://one", kind: ReviewSkipStore.kind, id: "install-1", data: Data(rows.utf8))
        let skips = ReviewSkipStore.local(server: "https://one", in: local, send: send)
        XCTAssertEqual(skips.list("install-1").keys, [ticketA])
        XCTAssertNil(try local.record(server: "https://one", kind: ReviewSkipStore.kind, id: "install-1"), "Gone once it waits to be sent")
        XCTAssertTrue(skips.list("install-2").isEmpty, "Another installation")
        XCTAssertTrue(ReviewSkipStore.local(server: "https://two", in: local, send: send).list("install-1").isEmpty, "Another server")

        let chief = message("chief", owner: "x", latest: 1)
        skips.write(skips.list("install-1").skipping(chief, at: 2, whole: true), for: "install-1")
        let offline = await skips.sendPending("install-1")
        XCTAssertFalse(offline)
        let relaunched = ReviewSkipStore.local(server: "https://one", in: local, send: send)
        XCTAssertEqual(relaunched.list("install-1").keys, [ticketA, chief.historyKey], "Kept through a relaunch")
        server.offline = false
        let online = await relaunched.sendPending("install-1")
        XCTAssertTrue(online)
        XCTAssertEqual(server.list.keys, [ticketA, chief.historyKey])
        XCTAssertNil(try local.record(server: "https://one", kind: ReviewSkipStore.pendingKind, id: "install-1"), "Nothing waits")
        XCTAssertEqual(relaunched.list("install-1"), server.list)

        server.refuse = true
        relaunched.write(relaunched.list("install-1").skipping(proposal, at: 3, whole: false), for: "install-1")
        let refused = await relaunched.sendPending("install-1")
        XCTAssertTrue(refused)
        XCTAssertEqual(relaunched.list("install-1"), server.list, "A refused skip goes")
        // The server's list arrives as the wire format, in milliseconds.
        XCTAssertEqual(try JSONDecoder().decode(ReviewSkipList.self, from: JSONEncoder().encode(server.list)), server.list)
    }

    // MARK: The session

    /// The phone's records and a server that merges what it is sent.
    @MainActor private final class Saved {
        var records: [String: Data] = [:]
        var list = ReviewSkipList()
        var offline = false
        var refuse = false
        func answer(_ sent: ReviewSkipList) async throws -> ReviewSkipList {
            if offline { throw URLError(.notConnectedToInternet) }
            if refuse { throw APIError(status: 400, message: "invalid skip") }
            list = list.merging(sent)
            return list
        }
    }
    @MainActor private final class Reads { var calls: [(limit: Int, cohort: [RecordKey])] = []; var answer: [ReviewItem]? = []; var hang = false }
    @MainActor private func session(_ saved: Saved, _ reads: Reads, wait: Duration = .seconds(3)) -> ReviewSession {
        let session = ReviewSession(skipStores: { _ in
            ReviewSkipStore(load: { saved.records[$0 + "/" + $1] }, save: { kind, installation, data in
                saved.records[kind + "/" + installation] = data
                return true
            }, send: { try await saved.answer($0) })
        }, readTail: { _, limit, cohort, _ in
            reads.calls.append((limit, cohort))
            if reads.hang { try? await Task.sleep(for: .seconds(30)) }
            return reads.answer
        }, entryWait: wait)
        // The server's list as the shell hands it over, before the view names the installation.
        session.receiveServerSkips(saved.list, store: AppStore(baseURL: URL(string: "http://127.0.0.1:1")!))
        return session
    }
    @MainActor private func review(_ items: [ReviewItem], unloaded: Int = 0, total: Int? = nil, current: Bool = true, whole: Bool = true, tail: Bool = false,
                                   serverSkipped: Int? = nil, sent: [RecordKey]? = nil) -> ReviewResponse {
        ReviewResponse(items: items, runningWorkerCount: 0, unloadedCount: unloaded, queueTotal: total ?? Set(items.map(\.historyKey)).count + unloaded,
                       serverSkippedCount: serverSkipped, holdsWholeQueue: whole,
                       fromTail: tail, installationId: "install", current: current, sentSkippedKeys: sent)
    }
    @MainActor private func store(_ items: [ReviewItem], unloaded: Int = 0, total: Int? = nil, current: Bool = true, whole: Bool = true,
                                  serverSkipped: Int? = nil, sent: [RecordKey]? = nil) -> AppStore {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        store.review = review(items, unloaded: unloaded, total: total, current: current, whole: whole, serverSkipped: serverSkipped, sent: sent)
        return store
    }
    /// Lets the session's own tasks run.
    @MainActor private func settle() async { try? await Task.sleep(for: .milliseconds(100)) }

    /// Entry must wait for the window and choose new work before saved skips.
    /// The queue-only tests do not exercise the session's asynchronous entry.
    @MainActor func testReviewEntryChoosesWaitingPassAndKeepsClearSummary() async {
        let saved = Saved(), reads = Reads()
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true)
        let review = session(saved, reads), app = store([proposal, chief])
        review.openReview(store: app)
        XCTAssertTrue(review.opening)
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        XCTAssertEqual(review.shown?.id, chief.id)
        app.review = self.review([proposal])
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        review.openReview(store: app)
        await settle()
        XCTAssertEqual(review.shown?.id, proposal.id)
        XCTAssertEqual(review.pass, .skipped)
        app.review = self.review([])
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        review.openReview(store: app)
        await settle()
        XCTAssertNil(review.shown)
        XCTAssertFalse(review.opening)
        XCTAssertEqual(review.summary.headline, "All clear.")
    }

    /// Risk: a skip lasts one app run, or the passes mix. A skip survives a relaunch; the new
    /// pass leaves it out, and the skipped pass holds only it.
    @MainActor func testASkipSurvivesARelaunchAndThePassesSplitTheQueue() async {
        let saved = Saved(), reads = Reads()
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let items = [proposal, chief]
        let first = session(saved, reads), app = store(items)
        first.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await first.startPass(.new, store: app)
        XCTAssertEqual(first.shown?.id, proposal.id)
        first.skip(proposal, store: app)
        XCTAssertEqual(first.shown?.id, chief.id)

        let relaunched = session(saved, reads), again = store(items)
        relaunched.update(store: again, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertEqual(relaunched.summary.passes, [.new, .skipped])
        await relaunched.startPass(.new, store: again)
        XCTAssertEqual(relaunched.shown?.id, chief.id)
        XCTAssertEqual(relaunched.upcoming(3).map(\.id), [chief.id])
        await relaunched.startPass(.skipped, store: again)
        XCTAssertEqual(relaunched.shown?.id, proposal.id)
        XCTAssertEqual(relaunched.upcoming(3).map(\.id), [proposal.id])
        XCTAssertTrue(reads.calls.isEmpty, "One window holds the whole queue: no read of its end")
    }

    /// Risk (web faults F1 and F3): the check starts before a read of this run, reads more
    /// than the skips it has not loaded, or a changed card past the window still counts as
    /// skipped and goes last.
    @MainActor func testTheEntryCheckReadsOnlyTheSkipsNotLoadedAfterTheFirstFreshWindow() async {
        let saved = Saved(), reads = Reads()
        let far = message("far", owner: "f", since: 8, latest: 1), farther = message("farther", owner: "g", since: 9, latest: 1)
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true).skipping(far, at: 2, whole: true).skipping(farther, at: 3, whole: true)
        let review = session(saved, reads), app = store([proposal], unloaded: 2, whole: false)
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: nil)
        await settle()
        XCTAssertTrue(reads.calls.isEmpty, "A saved view starts nothing")
        // The tail shows `far` with a new message: it is new again.
        reads.answer = [message("far", owner: "f", since: 8, latest: 2), farther]
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        XCTAssertEqual(reads.calls.map(\.cohort), [[far.historyKey, farther.historyKey]])
        XCTAssertEqual(reads.calls.first?.limit, 2)
        XCTAssertEqual(review.queue.history.priority, [ticketA, farther.historyKey])
        XCTAssertEqual(review.queue.history.skipped, [ticketA, farther.historyKey])
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 2)
        await settle()
        XCTAssertEqual(reads.calls.count, 1, "The check runs once per app run")
    }

    /// Risk (F1): a slow read leaves the skipped order unset, or the wait gives up with an
    /// empty cohort. It gives up after its wait with the cohort the phone knows.
    @MainActor func testTheEntryCheckGivesUpWithTheKnownCohort() async throws {
        let saved = Saved(), reads = Reads()
        reads.hang = true
        let far = message("far", owner: "f", since: 8, latest: 1)
        saved.list = ReviewSkipList().skipping(far, at: 2, whole: true)
        let review = session(saved, reads, wait: .milliseconds(50)), app = store([proposal], unloaded: 1, whole: false)
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertEqual(review.queue.history.priority, [])
        for _ in 0..<100 where review.queue.history.priority.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(review.queue.history.priority, [far.historyKey])
    }

    /// Risk (F4 and F5): a pass starts from an old check, or the skipped order moves during a
    /// pass. Each pass start reads the end for every skip, and a skip in a pass leaves the
    /// order as the pass began. Risk: the skipped cards sit only at the end of the queue, so a
    /// pass that picked from the top window bounced to the summary. The pass waits for the
    /// window it asked for.
    @MainActor func testEachPassStartReadsTheEndAgainAndWaitsForItsWindow() async {
        let saved = Saved(), reads = Reads()
        let far = message("far", owner: "f", since: 8, latest: 1)
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true).skipping(far, at: 2, whole: true)
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        // 40 entries: more than one window from the top holds.
        let session = session(saved, reads), app = store([chief], unloaded: 39, total: 40, whole: false)
        reads.answer = [proposal, far]
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        XCTAssertEqual(reads.calls.map(\.cohort), [[ticketA, far.historyKey]])
        XCTAssertEqual(session.queue.history.priority, [ticketA, far.historyKey])
        // `far` changed since the summary was read.
        let changed = message("far", owner: "f", since: 8, latest: 5)
        reads.answer = [proposal, changed]
        await session.startPass(.skipped, store: app)
        XCTAssertEqual(reads.calls.last?.cohort, [ticketA, far.historyKey])
        XCTAssertEqual(session.queue.history.priority, [ticketA], "The changed card is new and takes its place by age")
        XCTAssertEqual(app.viewRequest.windows.first, NavigationScope.reviewTail(60))
        XCTAssertTrue(session.holding, "The top window holds no skipped card: wait for the end")
        XCTAssertNil(session.shown)
        // The window from the end holds every entry, so nothing is left unloaded.
        app.review = review([proposal, changed], unloaded: 0, total: 40, whole: false, tail: true)
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertFalse(session.holding)
        XCTAssertEqual(session.shown?.id, proposal.id)
        session.skip(proposal, store: app)
        XCTAssertEqual(session.queue.history.priority, [ticketA])
        XCTAssertNil(session.shown, "The changed card is not part of the skipped pass")
        XCTAssertEqual([session.summary.newCount, session.summary.skippedCount], [1, 1])
        // A second skipped pass stays on the end of the queue: the queue's size decides.
        await session.startPass(.skipped, store: app)
        XCTAssertEqual(app.viewRequest.windows.first, NavigationScope.reviewTail(60))
        XCTAssertFalse(session.holding)
        XCTAssertEqual(session.shown?.id, proposal.id)
        await session.startPass(.new, store: app)
        XCTAssertEqual(reads.calls.count, 2, "The window from the end holds every skip: no read")
        XCTAssertEqual(app.viewRequest.windows.first, NavigationScope.baseWindows[0])
        XCTAssertTrue(session.holding)
        app.review = review([chief], unloaded: 39, total: 40, whole: false)
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertEqual(session.shown?.id, chief.id)
    }

    /// Risk: the window a pass asked for never arrives, as offline, and the pass waits forever.
    /// After the wait of a read it picks from what it has.
    @MainActor func testAPassStopsWaitingForItsWindowAfterTheWait() async throws {
        let saved = Saved(), reads = Reads()
        reads.answer = nil
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true)
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let session = session(saved, reads, wait: .milliseconds(50)), app = store([proposal, chief], unloaded: 38, total: 40, whole: false)
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await session.startPass(.skipped, store: app)
        XCTAssertTrue(session.holding)
        XCTAssertNil(session.shown)
        for _ in 0..<100 where session.holding { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(session.holding)
        XCTAssertEqual(session.shown?.id, proposal.id, "The skipped card the top window holds")
    }

    /// Risk: a Sidebar Review selection made while a pass start reads the end of the queue is
    /// undone when the read ends, and the cards open over the summary.
    @MainActor func testASummarySelectionDuringThePassReadKeepsTheSummary() async throws {
        let saved = Saved(), reads = Reads()
        reads.hang = true
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true)
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let session = session(saved, reads, wait: .milliseconds(200)), app = store([proposal, chief], unloaded: 38, total: 40, whole: false)
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        let order = session.queue.history.priority
        let start = Task { await session.startPass(.new, store: app) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(session.startingPass)
        session.showSummary()
        await start.value
        XCTAssertNil(session.shown)
        XCTAssertTrue(session.queue.summary)
        XCTAssertFalse(session.holding)
        XCTAssertEqual(session.queue.history.priority, order)
        XCTAssertEqual(app.viewRequest.windows.first, NavigationScope.baseWindows[0])
    }

    /// Risk: another device's skip, or an entry the server removed, never reaches the phone,
    /// or an ordinary new list ends the pass. The server's list replaces the queue's skips and
    /// the pass goes on.
    @MainActor func testTheServersListReachesTheQueueAndThePassGoesOn() async {
        let saved = Saved(), reads = Reads()
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let review = session(saved, reads), app = store([proposal, chief])
        review.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await review.startPass(.new, store: app)
        XCTAssertEqual(review.shown?.id, proposal.id)
        // The desktop skipped the Chief's message.
        review.receiveServerSkips(ReviewSkipList().skipping(chief, at: 5, whole: true), store: app)
        XCTAssertTrue(review.queue.saved.isSkipped(chief))
        XCTAssertEqual(review.pass, .new)
        XCTAssertEqual(review.upcoming(3).map(\.id), [proposal.id])
        XCTAssertEqual(review.queue.history.skipped, [chief.historyKey])
        // The entry left Review, and the server removed its skip.
        review.receiveServerSkips(ReviewSkipList(), store: app)
        XCTAssertTrue(review.queue.saved.isEmpty)
        XCTAssertEqual(review.upcoming(3).map(\.id), [proposal.id, chief.id])
    }

    /// Risk: in a queue longer than the window from the end, the skipped pass never reaches a
    /// skipped card whose entry still has a new card, as the server leaves that entry in place.
    /// The skipped pass puts every entry with a skipped card last; the new pass only the wholly skipped.
    @MainActor func testTheSkippedPassPutsEveryEntryWithASkippedCardLast() async {
        let saved = Saved(), reads = Reads()
        let ticketMessage = message("a-c", latest: 1)
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: false).skipping(chief, at: 2, whole: true)
        let session = session(saved, reads), app = store([proposal, ticketMessage, chief], unloaded: 70, total: 72, whole: false)
        reads.answer = []
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        XCTAssertEqual(session.queue.history.priority, [chief.historyKey], "Only the wholly skipped entry before a pass")
        await session.startPass(.skipped, store: app)
        XCTAssertEqual(Set(session.queue.history.priority), [ticketA, chief.historyKey])
        XCTAssertEqual(session.queue.history.skipped, [chief.historyKey], "The counts still use the wholly skipped entries")
        await session.startPass(.new, store: app)
        XCTAssertEqual(session.queue.history.priority, [chief.historyKey])
    }

    /// Risk: the server's installation changes during a run, and the old list's pass, hidden
    /// cards and skipped order stay, while the new list's skips are never checked.
    @MainActor func testANewInstallationStartsOverWithItsOwnList() async {
        let saved = Saved(), reads = Reads()
        let far = message("far", owner: "f", since: 8, latest: 1)
        saved.list = ReviewSkipList().skipping(proposal, at: 1, whole: true)
        let session = session(saved, reads), app = store([proposal], unloaded: 40, total: 41, whole: false)
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        await session.startPass(.skipped, store: app)
        XCTAssertEqual(session.pass, .skipped)
        var next = review([proposal], unloaded: 40, total: 41, whole: false)
        next.installationId = "install-2"
        reads.answer = []
        // The new installation's list, read after the server changed.
        session.receiveServerSkips(ReviewSkipList().skipping(far, at: 1, whole: true), store: app)
        app.review = next
        session.update(store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        await settle()
        XCTAssertNil(session.shown)
        XCTAssertTrue(session.queue.summary)
        XCTAssertEqual(session.pass, .new)
        XCTAssertEqual(session.queue.saved.keys, [far.historyKey])
        XCTAssertEqual(reads.calls.last?.cohort, [far.historyKey], "The new list's own check")
        XCTAssertEqual(session.queue.history.priority, [far.historyKey])
        XCTAssertEqual(app.viewRequest.windows.first, NavigationScope.baseWindows[0])
    }

    /// Risk: at launch a saved view's skipped count is set against the phone's current skipped
    /// keys, not the ones it was counted against. The saved copy keeps them.
    func testASavedViewKeepsTheSkippedKeysItWasCountedAgainst() throws {
        let body: [String: Any] = ["event": "snapshot", "wire_version": NavigationViewVersion.wire, "projection_version": NavigationViewVersion.projection,
            "view_id": "v", "scope_generation": 0, "ordering_generation": "o", "mode": "current", "content_version": "c",
            "coverage": ["scope": "s", "schema_version": 11, "semantics": "x", "epoch": "e", "revision": "1"],
            "authority": ["delivery_session_id": "d", "availability": ["state": "current", "generation": "1", "reason": NSNull()],
                          "permit": ["scope": "s", "runtime_epoch": "r", "installation_id": "i", "generation": "1"]],
            "content": ["records": [], "windows": [], "review_context": [], "review_summary": ["skipped": 1, "new": 0],
                        "counts": ["running_conversations": 0, "out_claims": 0, "review": 1, "unread": 0, "settled": 0]]]
        guard case .snapshot(var snapshot) = try APIClient.decoder().decode(ViewFrame.self, from: JSONSerialization.data(withJSONObject: body))
        else { return XCTFail("No snapshot") }
        XCTAssertNil(snapshot.sentReviewSkippedKeys, "The server sends none")
        snapshot.sentReviewSkippedKeys = [ticketA]
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let restored = try APIClient.decoder().decode(ViewSnapshot.self, from: encoder.encode(snapshot.savedDisplay))
        XCTAssertEqual(restored.sentReviewSkippedKeys, [ticketA])
        XCTAssertEqual(restored.content.reviewSummary?.skipped, 1)
    }

    /// Risk (web fault F2): the read of the end is taken for a read of the top, or the check
    /// tests more than the direction and refuses a good answer. Through the real client: the
    /// request holds only Review's window from the end, with the cohort last, and an answer
    /// whose window is not from the end is no answer.
    @MainActor func testTheReadOfTheEndTestsOnlyTheDirection() async throws {
        let base = URL(string: "https://tail.invalid")!
        let store = AppStore(baseURL: base, session: TailProtocol.session)
        TailProtocol.direction = "before"
        let cohort = [ticketA], skipped = [RecordKey(kind: "conversation", id: "c")]
        let items = try await store.readReviewTail(limit: 7, cohort: cohort, skipped: skipped)
        XCTAssertEqual(items?.count, 0)
        let sent = try XCTUnwrap(TailProtocol.lastView)
        let windows = try XCTUnwrap(sent["windows"] as? [[String: Any]])
        XCTAssertEqual(windows.count, 1)
        XCTAssertEqual(windows.first?["section"] as? String, "review")
        XCTAssertEqual(windows.first?["direction"] as? String, "before")
        XCTAssertEqual(windows.first?["limit"] as? Int, 7)
        XCTAssertEqual((sent["review_priority_keys"] as? [[String: String]])?.first?["id"], "a")
        XCTAssertEqual((sent["review_skipped_keys"] as? [[String: String]])?.first?["id"], "c")
        // The server answered with its own anchor and limit: still an answer from the end.
        TailProtocol.answerLimit = 3
        let normalized = try await store.readReviewTail(limit: 7, cohort: cohort, skipped: skipped)
        XCTAssertNotNil(normalized)
        TailProtocol.direction = "after"
        let fromTop = try await store.readReviewTail(limit: 7, cohort: cohort, skipped: skipped)
        XCTAssertNil(fromTop)
    }
}

/// Answers the view snapshot door with an empty queue whose Review window has the set direction.
private final class TailProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var direction = "before"
    nonisolated(unsafe) static var answerLimit: Int? = nil
    nonisolated(unsafe) static var lastView: [String: Any]?
    static var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TailProtocol.self]
        return URLSession(configuration: config)
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "tail.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "view" }?.value ?? "{}"
        let view = (try? JSONSerialization.jsonObject(with: Data(query.utf8))) as? [String: Any] ?? [:]
        Self.lastView = view
        let window: [String: Any] = ["window_id": "review", "request": ["section": "review", "owner": NSNull(), "group": "all", "child_filter": "all",
                                                                        "anchor": NSNull(), "direction": Self.direction, "limit": Self.answerLimit ?? 7],
                                     "members": [], "total": 40, "previous": NSNull(), "next": NSNull(), "forward_overlap": NSNull(), "backward_overlap": NSNull()]
        let body: [String: Any] = ["event": "snapshot", "wire_version": NavigationViewVersion.wire, "projection_version": NavigationViewVersion.projection,
            "view_id": "v", "scope_generation": view["scope_generation"] as? Int ?? 0, "ordering_generation": "o", "mode": "current", "content_version": "c",
            "coverage": ["scope": "s", "schema_version": 11, "semantics": "x", "epoch": "e", "revision": "1"],
            "authority": ["delivery_session_id": "d", "availability": ["state": "current", "generation": "1", "reason": NSNull()],
                          "permit": ["scope": "s", "runtime_epoch": "r", "installation_id": "i", "generation": "1"]],
            "content": ["records": [], "windows": [window], "review_context": [], "review_summary": ["skipped": 1, "new": 39],
                        "counts": ["running_conversations": 0, "out_claims": 0, "review": 40, "unread": 0, "settled": 0]]]
        let data = try! JSONSerialization.data(withJSONObject: body)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}