import Foundation
import XCTest
@testable import Panels

@MainActor final class ReviewChiefMessageTests: XCTestCase {
    /// The final page shares Chief's ordinary draft. A saved message clears only the draft
    /// it was taken from, at once, and goes to Chief's current conversation without a pointer read.
    func testSavedMessageClearsOnlyItsOwnDraftAtOnceAndLandsOnce() async throws {
        let api = makeAPI()
        ReviewChiefProtocol.state.reset(pointer: "original")
        ReviewChiefProtocol.state.fate = "accepted"
        defer { clean(api) }
        let page = ReviewChiefMessageModel()
        page.restore(api: api)
        page.composer.draft = "Original words"
        page.composer.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")]
        let chief = ConversationModel()
        chief.restore(owner: .chief, api: api)
        XCTAssertEqual(chief.draft, "Original words")
        XCTAssertEqual(chief.attachments.first?.fileName, "note.txt")
        chief.draft = "Words from Chief"
        page.restore(api: api)
        XCTAssertEqual(page.composer.draft, "Words from Chief")
        let sent = await page.send()
        XCTAssertTrue(sent)
        XCTAssertEqual(page.attempt?.state, "waiting")
        XCTAssertNil(page.note, "A saved message shows no status")
        let server = LocalStore.server(api.baseURL)
        let saved = try LocalStore.shared.outgoing.work(server: server, id: XCTUnwrap(page.attempt?.id))
        XCTAssertNil(saved?.message?.conversationId, "The server picks Chief's current conversation")
        XCTAssertEqual(saved?.message?.ownerReadThroughSequence, 0, "A send from this page marks no Chief message read")
        XCTAssertTrue(page.composer.draft.isEmpty)
        XCTAssertTrue(page.composer.attachments.isEmpty)
        XCTAssertFalse(page.sendBlocked, "Another message can follow at once")
        await Outbox.shared.drain(api: api)
        page.refreshAttempt()
        XCTAssertEqual(page.attempt?.state, "sent")
        XCTAssertEqual(ReviewChiefProtocol.state.posts.count, 1)
        XCTAssertEqual(ReviewChiefProtocol.state.pointerReads, 0)
        // A later identical edit belongs to the person, not the old message.
        chief.draft = "Words from Chief"
        let restored = ReviewChiefMessageModel()
        restored.restore(api: api)
        XCTAssertEqual(restored.composer.draft, "Words from Chief")
    }
    func testRejectedPhotoKeepsRestoredDraftAndAllowsExplicitNewAttempt() async throws {
        let api = makeAPI()
        ReviewChiefProtocol.state.reset(pointer: "old")
        ReviewChiefProtocol.state.postStatus = 422
        defer { clean(api) }
        let page = ReviewChiefMessageModel()
        page.restore(api: api)
        page.composer.draft = "Keep refused words"
        // Saved drafts can predate preparation and do not enter through attach again.
        #if SWIFT_PACKAGE
        let fixture = Bundle.module.url(forResource: "photo", withExtension: "heic", subdirectory: "Fixtures")
        #else
        let fixture = Bundle(for: Self.self).url(forResource: "photo", withExtension: "heic")
        #endif
        let heic = try Data(contentsOf: XCTUnwrap(fixture))
        page.composer.attachments = [.init(piece: "image", data: heic.base64EncodedString(), mediaType: "image/heic", fileName: "Saved.heic")]
        _ = await page.send()
        await Outbox.shared.drain(api: api)
        page.refreshAttempt()
        let first = try XCTUnwrap(page.attempt?.id)
        XCTAssertEqual(page.attempt?.state, "failed")
        XCTAssertTrue(page.attempt?.note.lowercased().contains("photo") == true)
        XCTAssertEqual(page.note, page.attempt?.note)
        XCTAssertFalse(page.sendBlocked)
        page.composer.reloadDraft()
        XCTAssertEqual(page.composer.draft, "Keep refused words")
        XCTAssertEqual(page.composer.attachments.count, 1)
        let submitted = try XCTUnwrap(ReviewChiefProtocol.state.posts.first?["content"] as? [[String: Any]])
        XCTAssertEqual(submitted.last?["media_type"] as? String, "image/jpeg")
        XCTAssertEqual(submitted.last?["file_name"] as? String, "Saved.jpg")
        XCTAssertNotEqual(submitted.last?["data"] as? String, heic.base64EncodedString())
        let restored = ReviewChiefMessageModel()
        restored.restore(api: api)
        XCTAssertEqual(restored.attempt?.id, first)
        XCTAssertEqual(restored.composer.draft, "Keep refused words")
        restored.composer.draft = "Corrected words"
        ReviewChiefProtocol.state.postStatus = 200
        ReviewChiefProtocol.state.fate = "queued"
        _ = await restored.send()
        XCTAssertNotEqual(restored.attempt?.id, first)
        XCTAssertTrue(restored.composer.draft.isEmpty)
        XCTAssertTrue(restored.composer.attachments.isEmpty)
        await Outbox.shared.drain(api: api)
        restored.refreshAttempt()
        XCTAssertEqual(restored.attempt?.state, "sent")
        XCTAssertEqual(restored.attempt?.note, "", "An older home's queued answer is a plain delivery")
        XCTAssertEqual(ReviewChiefProtocol.state.posts.count, 2)
        let retried = try XCTUnwrap(ReviewChiefProtocol.state.posts.last?["content"] as? [[String: Any]])
        XCTAssertEqual(retried.first?["text"] as? String, "Corrected words")
    }
    func testUnreadableAttemptKeepsItsIdentityAndRemainingBytes() async throws {
        let api = makeAPI()
        ReviewChiefProtocol.state.reset(pointer: "original")
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("phone.store")
        let outbox = Outbox(store: LocalStore(url: url))
        let server = LocalStore.server(api.baseURL)
        let id = "original-id"
        let work = PendingWork(id: id, created: .now, kind: .message, owner: .chief,
            message: ConversationSend(conversationId: nil, content: [.init(text: "Already submitted")], senderMessageId: id, sentAtUnixMilliseconds: 123),
            draftID: ReviewChiefMessageModel.attemptDraftID)
        try outbox.store.outgoing.enqueue(work, server: server)
        try outbox.store.outgoing.beginAttempt(server: server, id: id)
        let damaged = Data("unreadable".utf8)
        try replaceOutgoingPayload(damaged, storeURL: url, server: server, id: id)

        let page = ReviewChiefMessageModel(outbox: outbox)
        page.restore(api: api)
        XCTAssertEqual(page.attempt?.id, id)
        XCTAssertNil(page.storageError, "Previous delivery status comes from the index")
        await outbox.drain(api: api)
        page.refreshAttempt()
        XCTAssertTrue(page.canRetrySend)
        page.composer.draft = "Newer words"
        page.retrySend()
        XCTAssertNotNil(page.error)
        let sent = await page.send()
        XCTAssertFalse(sent)
        XCTAssertEqual(page.composer.draft, "Newer words")
        let reopened = LocalStore(url: url)
        XCTAssertEqual(try reopened.outgoing.allSummaries(server: server).map(\.id), [id])
        XCTAssertEqual(try reopened.record(server: server, kind: "outbox", id: id)?.payload, damaged)
        XCTAssertTrue(ReviewChiefProtocol.state.posts.isEmpty)
    }

    func testUnsettledRetryResendsOriginalAndLeavesNewerDraft() async throws {
        let api = makeAPI()
        ReviewChiefProtocol.state.reset(pointer: "original")
        ReviewChiefProtocol.state.fate = "accepted"
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("phone.store")))
        let server = LocalStore.server(api.baseURL)
        let id = "original-id"
        let file = ConversationSend.Piece(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")
        let work = PendingWork(id: id, created: .now, kind: .message, owner: .chief,
            message: ConversationSend(conversationId: nil, content: [.init(text: "Original words"), file], senderMessageId: id, sentAtUnixMilliseconds: 123),
            draftID: ReviewChiefMessageModel.attemptDraftID)
        try outbox.store.outgoing.enqueue(work, server: server)
        try outbox.store.outgoing.beginAttempt(server: server, id: id)
        _ = try outbox.store.outgoing.countUnsettledAttempt(server: server, id: id, bound: 1, note: "Reply lost")
        let page = ReviewChiefMessageModel(outbox: outbox)
        page.restore(api: api)
        page.composer.draft = "Newer words"
        XCTAssertTrue(page.canRetrySend)
        page.retrySend()
        await outbox.drain(api: api)
        page.refreshAttempt()
        XCTAssertEqual(page.attempt?.state, "sent")
        XCTAssertEqual(page.composer.draft, "Newer words")
        XCTAssertEqual(ReviewChiefProtocol.state.posts.count, 1)
        let post = try XCTUnwrap(ReviewChiefProtocol.state.posts.first)
        XCTAssertEqual(post["sender_message_id"] as? String, id)
        let content = try XCTUnwrap(post["content"] as? [[String: Any]])
        XCTAssertEqual(content.first?["text"] as? String, "Original words")
        XCTAssertEqual(content.last?["data"] as? String, file.data)
    }

    func testFailedLocalSaveKeepsVisibleAndSavedDraft() async throws {
        let api = makeAPI()
        ReviewChiefProtocol.state.reset(pointer: "original")
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("phone.store")
        let store = LocalStore(url: url, beforeSave: { throw CocoaError(.fileWriteUnknown) })
        let page = ReviewChiefMessageModel(outbox: Outbox(store: store))
        page.restore(api: api)
        let file = ConversationSend.Piece(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")
        page.composer.draft = "Keep these words"
        page.composer.attachments = [file]

        let sent = await page.send()
        XCTAssertFalse(sent)
        XCTAssertNotNil(page.error)
        XCTAssertFalse(page.sendBlocked)
        XCTAssertEqual(page.composer.draft, "Keep these words")
        XCTAssertEqual(page.composer.attachments, [file])
        let server = LocalStore.server(api.baseURL), reopened = LocalStore(url: url)
        let draft = try reopened.outgoing.captureDraft(server: server, id: ReviewChiefMessageModel.chiefDraftID)
        XCTAssertEqual(draft.text?.payload, Data("Keep these words".utf8))
        XCTAssertEqual(try JSONDecoder().decode([ConversationSend.Piece].self, from: XCTUnwrap(draft.attachments?.payload)), [file])
        XCTAssertTrue(try reopened.outgoing.allSummaries(server: server).isEmpty)
        XCTAssertTrue(ReviewChiefProtocol.state.posts.isEmpty)
    }

    func testDeliveryReadFailureKeepsCurrentEditsAndChecksAgainBeforeSend() async throws {
        let api = makeAPI()
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let blocker = directory.appendingPathComponent("file")
        try Data().write(to: blocker)
        let store = LocalStore(url: blocker.appendingPathComponent("phone.store"))
        let page = ReviewChiefMessageModel(outbox: Outbox(store: store))
        page.restore(api: api)
        XCTAssertNotNil(page.storageError)
        page.composer.draft = "Current words"
        let file = ConversationSend.Piece(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")
        page.composer.attachments = [file]
        page.refreshAttempt()
        page.restore(api: api)
        let sent = await page.send()
        XCTAssertFalse(sent)
        XCTAssertEqual(page.composer.draft, "Current words")
        XCTAssertEqual(page.composer.attachments, [file])
    }

    private func temporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
    private func makeAPI() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewChiefProtocol.self]
        return APIClient(baseURL: URL(string: "https://review-chief-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
    }
    private func clean(_ api: APIClient) {
        let server = LocalStore.server(api.baseURL)
        for kind in ["outbox", "draft", "attachments", "cache"] {
            for record in (try? LocalStore.shared.records(server: server, kind: kind)) ?? [] {
                if let id = record.key.components(separatedBy: "\u{1f}").last {
                    try? LocalStore.shared.remove(server: server, kind: kind, id: id)
                }
            }
        }
    }
}

private final class ReviewChiefState: @unchecked Sendable {
    private let lock = NSLock()
    private var current: String?
    private var outcome = "uncertain"
    private var received: String?
    private var queued = false
    private var sent: [[String: Any]] = []
    private var reads: [String] = []
    private var delay = false
    private var pointers = 0
    private var pointerDelivery: (@Sendable () -> Void)?
    private var status = 200
    var pointerSuspended: Bool { lock.withLock { pointerDelivery != nil } }
    func holdPointer(_ delivery: @escaping @Sendable () -> Void) { lock.withLock { pointerDelivery = delivery } }
    func releasePointer() {
        let delivery = lock.withLock { let delivery = pointerDelivery; pointerDelivery = nil; return delivery }
        delivery?()
    }
    var delayPointer: Bool { get { lock.withLock { delay } } set { lock.withLock { delay = newValue } } }
    var pointerReads: Int { lock.withLock { pointers } }
    var pointer: String? { get { lock.withLock { current } } set { lock.withLock { current = newValue } } }
    var fate: String { get { lock.withLock { outcome } } set { lock.withLock { outcome = newValue } } }
    var receipt: String? { get { lock.withLock { received } } set { lock.withLock { received = newValue } } }
    var held: Bool { get { lock.withLock { queued } } set { lock.withLock { queued = newValue } } }
    var posts: [[String: Any]] { lock.withLock { sent } }
    var receiptPaths: [String] { lock.withLock { reads } }
    var postStatus: Int { get { lock.withLock { status } } set { lock.withLock { status = newValue } } }
    func reset(pointer: String?) { lock.withLock { current = pointer; outcome = "uncertain"; received = nil; queued = false; sent = []; reads = []; delay = false; pointers = 0; pointerDelivery = nil; status = 200 } }
    func response(_ request: URLRequest) throws -> Data {
        try lock.withLock {
            let path = request.url!.path
            let value: [String: Any]
            if request.httpMethod == "POST" {
                var data = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open(); defer { stream.close() }
                    var buffer = [UInt8](repeating: 0, count: 4096)
                    while stream.hasBytesAvailable {
                        let size = stream.read(&buffer, maxLength: buffer.count)
                        if size <= 0 { break }
                        data.append(buffer, count: size)
                    }
                }
                let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                sent.append(body)
                // An uncertain first send deliberately supplies no destination.
                value = status == 422 ? ["detail": "unsupported or invalid conversation image"]
                    : ["fate": outcome, "conversation_id": body["conversation_id"] ?? NSNull()]
            } else if path == "/api/chief/conversation" {
                pointers += 1
                value = ["conversation_id": current as Any? ?? NSNull()]
            } else if path.hasSuffix("/view/receipts") {
                reads.append(path)
                value = ["receipts": received.map { [["sender_message_id": sent.last?["sender_message_id"] ?? "", "fate": $0]] } ?? []]
            } else {
                let prompts: [[String: Any]] = queued ? [["held_prompt_id": "held", "sender_message_id": sent.last?["sender_message_id"] ?? "", "content": []]] : []
                value = ["backend_key": "codex", "held_prompts": prompts]
            }
            return try JSONSerialization.data(withJSONObject: value)
        }
    }
}
private final class ReviewChiefProtocol: URLProtocol, @unchecked Sendable {
    static let state = ReviewChiefState()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            let data = try Self.state.response(request)
            if request.url?.path == "/api/chief/conversation", Self.state.delayPointer {
                Self.state.holdPointer { self.deliver(data) }
            } else { deliver(data) }
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    private func deliver(_ data: Data) {
        let status = request.httpMethod == "POST" ? Self.state.postStatus : 200
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
