import Foundation
import XCTest
@testable import Panels

/// Unsent offline skips and server-driven passes on iOS.
/// Accepted skips are evaluated on the server (`GET /api/review/queue`); the phone only persists
/// unsent skips until `POST /api/review-skips` accepts or permanently refuses them.
final class ReviewSkipsTests: XCTestCase {
    private let proposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 1)
    private func message(_ conversation: String, owner: String = "a", since: Double = 2, latest: Int?, skipped: Bool = false) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "message", title: "A", waitingSince: since, conversationId: conversation, ownerKind: "ticket", ownerId: owner, serverSkipped: skipped)
        item.latestOwnerMessageSequence = latest
        return item
    }
    private func ask(_ conversation: String, since: Double) -> ReviewItem {
        ReviewItem(reviewItemType: "ask", title: "M", waitingSince: since, conversationId: conversation, ownerKind: "manager", ownerId: "m")
    }
    private let ticketA = RecordKey(kind: "ticket", id: "a")

    /// Distinct risk: an unsent offline skip hides only the exact server-stamped mark it skipped,
    /// and stops hiding as soon as a newer proposal, message, or ask arrives.
    func testPendingSkipCoversOnlyCurrentMarkAndEndsOnNewerWork() {
        let read = message("a-c", latest: 5)
        var list = ReviewSkipList().skipping(proposal, at: 1, whole: false).skipping(read, at: 2, whole: true)
        XCTAssertTrue(list.isSkipped(proposal))
        XCTAssertTrue(list.isSkipped(read))
        let revised = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 2)
        XCTAssertFalse(list.isSkipped(revised))
        XCTAssertFalse(list.isSkipped(message("a-c", latest: 6)))
        XCTAssertFalse(list.isSkipped(message("a-other", latest: 1)))
        XCTAssertTrue(list.isSkipped(proposal))
        XCTAssertTrue(list.isSkipped(message("a-c", latest: 4)))
        list = list.skipping(message("a-n", latest: nil), at: 3, whole: true)
        XCTAssertTrue(list.isSkipped(message("a-n", latest: nil)))
        XCTAssertFalse(list.isSkipped(message("a-n", latest: 1)))
        let asked = ReviewSkipList().skipping(ask("m-c", since: 10), at: 1, whole: true)
        XCTAssertTrue(asked.isSkipped(ask("m-c", since: 10)))
        XCTAssertFalse(asked.isSkipped(ask("m-c", since: 11)))
        // Wire round-trip preserves underscore conversation keys and millisecond timestamps.
        let underscored = ReviewSkipList().skipping(message("conv_worker_1", latest: 7), at: 12, whole: true)
        let decoded = try? JSONDecoder().decode(ReviewSkipList.self, from: JSONEncoder().encode(underscored))
        XCTAssertEqual(decoded, underscored)
        // Cap retains the newest entries.
        var many = ReviewSkipList()
        for index in 0..<4 { many = many.skipping(message("c\(index)", owner: "t\(index)", latest: 1), at: Double(index), whole: true) }
        XCTAssertEqual(Set(many.limited(to: 2).keys.map(\.id)), ["t2", "t3"])
    }

    /// Distinct risk: an offline skip is lost across a relaunch or retried forever after a 4xx refusal.
    @MainActor func testOfflineSkipsSurviveRelaunchFlushWhenOnlineAndDropOnRefusal() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let local = LocalStore(url: directory.appendingPathComponent("skips.store"))
        let server = Saved()
        server.offline = true
        let send: ReviewSkipStore.Send = { try await server.accept($0) }

        let skips = ReviewSkipStore.local(server: "https://one", in: local, send: send)
        let chief = message("chief", owner: "x", latest: 1)
        skips.enqueue(proposal, at: 1, whole: false, for: "install-1")
        skips.enqueue(chief, at: 2, whole: true, for: "install-1")
        XCTAssertEqual(skips.pendingList("install-1").keys, [ticketA, chief.historyKey])
        XCTAssertTrue(skips.pendingList("install-2").isEmpty, "Another installation stays isolated")
        XCTAssertTrue(ReviewSkipStore.local(server: "https://two", in: local, send: send).pendingList("install-1").isEmpty, "Another server stays isolated")

        let offline = await skips.sendPending("install-1")
        XCTAssertFalse(offline)

        let relaunched = ReviewSkipStore.local(server: "https://one", in: local, send: send)
        XCTAssertEqual(relaunched.pendingList("install-1").keys, [ticketA, chief.historyKey], "Kept through a relaunch")

        server.offline = false
        let online = await relaunched.sendPending("install-1")
        XCTAssertTrue(online)
        XCTAssertEqual(server.received.keys, [ticketA, chief.historyKey])
        XCTAssertTrue(relaunched.pendingList("install-1").isEmpty)
        XCTAssertNil(try local.record(server: "https://one", kind: ReviewSkipStore.pendingKind, id: "install-1"), "Cleared once accepted")

        server.refuse = true
        relaunched.enqueue(proposal, at: 3, whole: false, for: "install-1")
        let refused = await relaunched.sendPending("install-1")
        XCTAssertTrue(refused)
        XCTAssertTrue(relaunched.pendingList("install-1").isEmpty, "A 4xx-refused skip is dropped")
    }

    // MARK: Session integration with server-owned queue

    @MainActor private final class Saved {
        var records: [String: Data] = [:]
        var received = ReviewSkipList()
        var offline = false
        var refuse = false
        func accept(_ sent: ReviewSkipList) async throws {
            if offline { throw URLError(.notConnectedToInternet) }
            if refuse { throw APIError(status: 400, message: "invalid skip") }
            received = received.merging(sent)
        }
    }

    @MainActor private func makeSession(_ saved: Saved) -> ReviewSession {
        ReviewSession(skipStores: { _ in
            ReviewSkipStore(load: { saved.records[$0 + "/" + $1] }, save: { kind, installation, data in
                saved.records[kind + "/" + installation] = data
                return true
            }, send: { try await saved.accept($0) })
        })
    }

    @MainActor private func review(_ items: [ReviewItem], installation: String = "install") -> ReviewResponse {
        ReviewResponse(items: items, runningWorkerCount: 0, installationId: installation, current: true, entryTotal: Set(items.map(\.historyKey)).count)
    }

    /// Distinct risk: a message that arrives while its card is open is skipped unseen. The card
    /// shows the run it read, and the queue's mark already holds the newer message.
    @MainActor func testSkipCoversOnlyTheMessagesTheCardShowed() {
        let saved = Saved()
        saved.offline = true
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let session = makeSession(saved)
        let shown = message("a-c", latest: 3)
        session.update(review: review([shown]), store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        session.startPass(.new)
        session.messageDecisions.decision(for: shown, savedWork: ReviewSavedWork()).present(through: 3)
        let arrived = message("a-c", latest: 4)
        session.update(review: review([arrived]), store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertEqual(session.shown?.id, shown.id)

        session.skip(shown, store: app)
        let mark = session.queue.pendingSkips.entries[shown.historyKey]?.marks.messages["a-c"] ?? nil
        XCTAssertEqual(mark, 3)
        XCTAssertFalse(session.queue.pendingSkips.isSkipped(arrived))
    }

    /// Recovery from an unavailable queue must update the summary without starting a pass.
    @MainActor func testReviewSummaryStaysUntilAnExplicitPassStarts() {
        let saved = Saved()
        let skippedProposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 1, serverSkipped: true)
        let chief = message("chief", owner: "x", since: 3, latest: 1, skipped: false)
        let session = makeSession(saved)
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)

        session.update(review: nil, unavailable: true, store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertTrue(session.unavailable)
        XCTAssertFalse(session.loaded)
        XCTAssertNil(session.shown)

        session.update(review: review([skippedProposal, chief]), store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertNil(session.shown)
        XCTAssertEqual(session.summary.passes, [.new, .skipped])
        session.startPass(.new)
        XCTAssertEqual(session.shown?.id, chief.id)

        session.showSummary()
        XCTAssertNil(session.shown)
        session.startPass(.skipped)
        XCTAssertEqual(session.shown?.id, skippedProposal.id)

        session.showSummary()
        session.update(review: review([]), store: app, savedWork: ReviewSavedWork(), freshSession: 1)
        XCTAssertNil(session.shown)
        XCTAssertEqual(session.summary.headline, "All clear.")
    }

    /// Distinct risk: an offline skip does not hide the card across a relaunch or an installation
    /// change leaks the old installation's pass state.
    @MainActor func testOfflineSkipSplitsPassesAcrossRelaunchAndNewInstallationResetsState() {
        let saved = Saved()
        saved.offline = true
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let items = [proposal, chief]
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)

        let first = makeSession(saved)
        first.update(review: review(items), store: app, savedWork: ReviewSavedWork(), freshSession: nil)
        first.startPass(.new)
        XCTAssertEqual(first.shown?.id, proposal.id)
        first.skip(proposal, store: app)
        XCTAssertEqual(first.shown?.id, chief.id)

        // Relaunch while still offline: unsent skip still splits new and skipped passes cleanly.
        let relaunched = makeSession(saved)
        relaunched.update(review: review(items), store: app, savedWork: ReviewSavedWork(), freshSession: nil)
        XCTAssertEqual(relaunched.summary, ReviewSummary(newCount: 1, skippedCount: 1))
        relaunched.startPass(.new)
        XCTAssertEqual(relaunched.shown?.id, chief.id)
        relaunched.startPass(.skipped)
        XCTAssertEqual(relaunched.shown?.id, proposal.id)

        // Installation changes mid-run: pass resets to summary with the new installation's empty pending skips.
        relaunched.update(review: review(items, installation: "install-2"), store: app, savedWork: ReviewSavedWork(), freshSession: nil)
        XCTAssertNil(relaunched.shown)
        XCTAssertTrue(relaunched.queue.summary)
        XCTAssertEqual(relaunched.pass, .new)
        XCTAssertEqual(relaunched.summary, ReviewSummary(newCount: 2, skippedCount: 0))
    }
}
