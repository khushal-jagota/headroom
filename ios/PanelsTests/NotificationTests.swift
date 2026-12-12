import XCTest
import UserNotifications
import os
@testable import Panels

final class NotificationTests: XCTestCase {
    func testExistingWebRoutesAndReviewItemBecomeNativeDestinations() {
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/t_42"), .ticket("t_42"))
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/item/m_9"), .orchestrator("m_9"))
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/manager/m_9"), .orchestrator("m_9"))
        XCTAssertEqual(NotificationRouting.destination("/#/agents/chief-of-staff"), .chief)
        XCTAssertEqual(NotificationRouting.destination("/#/review?ticket=t_42"), .review(ticketID: "t_42"))
        XCTAssertEqual(NotificationRouting.destination("/#/review"), .review(ticketID: nil))
        for route in ["https://evil.example/#/workspace/t_42", "//#/workspace/t_42", "/#/workspace/a%2Fb", "/#/workspace/..", "/#/workspace/", "/#/review?ticket=", "/#/unknown", "/#/workspace/t_42?redirect=evil"] {
            XCTAssertNil(NotificationRouting.destination(route), route)
        }
    }

    /// The server's push `content-state` reaches the widget only if these keys decode. A mismatch fails silently on the phone.
    func testReviewLiveActivityContentStateDecodesTheSharedServerFixture() throws {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "review-live-activity", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "review-live-activity", withExtension: "json"))
#endif
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        func state(_ key: String) throws -> ReviewActivityContentState {
            try JSONDecoder().decode(ReviewActivityContentState.self, from: JSONSerialization.data(withJSONObject: fixture[key]!))
        }
        XCTAssertEqual(try state("update"), ReviewActivityContentState(count: 4, skipped: 1, arrivedTitle: "Work move feels live and finishes clearly"))
        XCTAssertEqual(try state("clear"), ReviewActivityContentState(count: 0, skipped: 0, arrivedTitle: nil))
        // A server that sends no skipped count still decodes, and its words stay neutral.
        let legacy = try JSONDecoder().decode(ReviewActivityContentState.self, from: Data(#"{"count":3}"#.utf8))
        XCTAssertNil(legacy.skipped)
        XCTAssertEqual([legacy.headline, legacy.detail], ["3 to review.", "Ready to review."])
    }

    /// The activity says what Review's summary says for the same new and skipped cards, and never
    /// calls the total new while a skipped card waits.
    func testReviewLiveActivitySaysWhatReviewSays() {
        for (new, skipped) in [(0, 0), (3, 0), (0, 2), (2, 1)] {
            let activity = ReviewActivityContentState(count: new + skipped, skipped: skipped, arrivedTitle: nil)
            let review = ReviewSummary(newCount: new, skippedCount: skipped)
            XCTAssertEqual([activity.headline, activity.detail], [review.headline, review.detail], "\(new) new, \(skipped) skipped")
            if skipped > 0 { XCTAssertFalse(activity.headline.contains("\(new + skipped) new"), activity.headline) }
        }
        XCTAssertEqual(ReviewActivityContentState(count: 3, skipped: 1, arrivedTitle: nil).detail, "2 new, 1 skipped.")
        XCTAssertEqual(ReviewActivityContentState(count: 1, skipped: 1, arrivedTitle: nil).detail, "Nothing new.")
        XCTAssertTrue(ReviewActivityContentState(count: 1, skipped: 1, arrivedTitle: nil).onlySkipped)
    }

    /// Reversed callbacks previously selected and retained the older activity.
    func testInventorySelectsStartGenerationBeforeTokensAndKeepsLegacyOrderStable() throws {
        let older = LiveActivityTokens.Activity(id: "z-old", generation: 1, state: "active")
        let newer = LiveActivityTokens.Activity(id: "a-new", generation: 2, state: "active")
        let retained = LiveActivityTokens.Activity(id: "retained", generation: 0, state: "ended")
        let beforeTokens = ReviewActivityInventory.snapshot(activities: [older, newer, retained], tokens: [:], pushToStart: nil)
        XCTAssertEqual(beforeTokens.selectedActivityID, "a-new")
        XCTAssertNil(beforeTokens.updateToken)
        let afterReversedCallbacks = ReviewActivityInventory.snapshot(activities: [newer, older],
            tokens: ["a-new": "new-token", "z-old": "late-old-token"], pushToStart: nil)
        XCTAssertEqual(afterReversedCallbacks.selectedActivityID, "a-new")
        XCTAssertEqual(afterReversedCallbacks.updateToken, "new-token")
        let legacy = ["b", "a"].map { LiveActivityTokens.Activity(id: $0, generation: nil, state: "active") }
        XCTAssertEqual(ReviewActivityInventory.selectedID(legacy), ReviewActivityInventory.selectedID(Array(legacy.reversed())))
        XCTAssertNil(ReviewActivityInventory.selectedID([retained]))
        let newestRetained = LiveActivityTokens.Activity(id: "retained-new", generation: 3, state: "stale")
        XCTAssertEqual(ReviewActivityInventory.selectedID([older, newestRetained]), "retained-new")
        let newestEnded = LiveActivityTokens.Activity(id: "ended-new", generation: 4, state: "ended")
        XCTAssertNil(ReviewActivityInventory.selectedID([older, newestEnded]))
        // ActivityKit removes the newer activity. Its generation must survive the removal.
        let watermark = try XCTUnwrap(beforeTokens.activities.compactMap(\.generation).max())
        let lateOldCallback = ReviewActivityInventory.snapshot(activities: [older], tokens: [older.id: "late-old-token"],
            pushToStart: nil, minimumGeneration: watermark)
        XCTAssertNil(lateOldCallback.selectedActivityID)
        XCTAssertNil(lateOldCallback.updateToken)
        XCTAssertEqual(lateOldCallback.observedGeneration, watermark)
        XCTAssertNil(ReviewActivityInventory.selectedID(legacy, minimumGeneration: watermark))
        XCTAssertEqual(ReviewActivityInventory.selectedID([newer], minimumGeneration: watermark), newer.id)
        XCTAssertEqual(ReviewActivityInventory.selectedID([newestRetained], minimumGeneration: 3), newestRetained.id)
    }

    /// Empty inventory and an unavailable token must remain explicit wire facts.
    func testLiveActivityInventoryEncoding() throws {
        let empty = try JSONSerialization.jsonObject(with: JSONEncoder().encode(LiveActivityTokens())) as! [String: Any]
        XCTAssertEqual((empty["activities"] as? [Any])?.count, 0)
        XCTAssertTrue(empty["selected_activity_id"] is NSNull)
        XCTAssertTrue(empty["update_token"] is NSNull)
        XCTAssertNil(empty["push_to_start_token"])
        let legacy = LiveActivityTokens.Activity(id: "legacy", generation: nil, state: "stale")
        let fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(legacy)) as! [String: Any]
        XCTAssertTrue(fields["generation"] is NSNull)
    }

    /// Reports must never overtake a request or acknowledge a generation unseen by that snapshot.
    func testInventoryReportsSerializeAndRetainObservedGeneration() throws {
        var reports = ReviewActivityReports()
        let empty = LiveActivityTokens()
        var token = empty
        token.selectedActivityID = "new"
        token.updateToken = "token"
        reports.append(empty, observedGeneration: 0)
        XCTAssertEqual(try XCTUnwrap(reports.next()).revision, 1)
        reports.append(token, observedGeneration: 2)
        XCTAssertNil(reports.next())
        reports.finish(success: true)
        let next = try XCTUnwrap(reports.next())
        XCTAssertEqual(next.snapshot, token)
        XCTAssertEqual(next.observedGeneration, 2)
        XCTAssertEqual(next.revision, 2)
        reports.finish(success: false)
        XCTAssertEqual(try XCTUnwrap(reports.next()).revision, 3)
        reports.finish(success: true)
        reports.append(empty, observedGeneration: 2)
        XCTAssertEqual(try XCTUnwrap(reports.next()).observedGeneration, 2)
    }

    /// The controller must honor the queue across real suspended URLSession requests and registration changes.
    @MainActor func testControllerSerializesReportsAndRejectsLateRegistrationScope() async throws {
        SerialLiveActivityURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SerialLiveActivityURLProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel(); SerialLiveActivityURLProtocol.reset() }
        let controller = NotificationController(registrationEnabled: true, notificationAuthorization: { .authorized },
                                                bundleIdentifier: { "app.panels.test" })
        let api = APIClient(baseURL: URL(string: "https://serial-push.invalid")!, session: session)
        var empty = LiveActivityTokens()
        var enumerationGenerations: [Int] = []
        controller.refreshInventory = { generation in
            enumerationGenerations.append(generation)
            controller.liveActivityTokensChanged(empty)
        }
        defer { controller.refreshInventory = nil }
        controller.receivedDeviceToken(Data([1]))
        let refresh = Task { await controller.refresh(using: api) }
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 1 }
        let first = try XCTUnwrap(SerialLiveActivityURLProtocol.reports.first)
        XCTAssertEqual(first.fields["registration_version"] as? Int, 1)
        empty.activities = [LiveActivityTokens.Activity(id: "new", generation: nil, state: "active")]
        empty.selectedActivityID = "new"
        empty.updateToken = "new-token"
        controller.liveActivityTokensChanged(empty)
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(SerialLiveActivityURLProtocol.reports.count, 1, "The second request cannot overtake the held first request")
        first.transport.complete(generation: 0)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 2 }
        let second = SerialLiveActivityURLProtocol.reports[1]
        XCTAssertEqual(second.fields["revision"] as? Int, 2)
        XCTAssertEqual(second.fields["update_token"] as? String, "new-token")
        // Register another device while its predecessor's report remains suspended.
        controller.receivedDeviceToken(Data([2]))
        try await waitFor { SerialLiveActivityURLProtocol.registrations == 2 }
        second.transport.complete(generation: 99)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 3 }
        let replacement = SerialLiveActivityURLProtocol.reports[2]
        XCTAssertEqual(replacement.fields["registration_version"] as? Int, 2)
        XCTAssertEqual(replacement.fields["revision"] as? Int, 1)
        XCTAssertEqual(replacement.fields["observed_generation"] as? Int, 0, "The old scope's late generation cannot affect this registration")
        replacement.transport.complete(generation: 3)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 4 }
        let reenumerated = SerialLiveActivityURLProtocol.reports[3]
        XCTAssertEqual(enumerationGenerations.last, 3, "The fresh ActivityKit enumeration receives the acknowledged watermark")
        XCTAssertEqual(reenumerated.fields["observed_generation"] as? Int, 3)
        XCTAssertEqual(reenumerated.fields["revision"] as? Int, 2)
        reenumerated.transport.complete(generation: 3)
        await refresh.value
    }

    @MainActor private func waitFor(_ predicate: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<2_000 {
            if predicate() { return }
            try? await Task.sleep(for: .milliseconds(1))
        }
        XCTFail("The held transport did not reach the expected boundary", file: file, line: line)
        throw URLError(.timedOut)
    }

    @MainActor func testColdLaunchRetainsTapAndRejectsAnotherServer() throws {
        let controller = NotificationController()
        let payload: [AnyHashable: Any] = ["server_url": "https://panels.example:443/", "route": "/#/workspace/t_42"]
        controller.receivedTap(NotificationRouting.parse(payload))
        XCTAssertNotNil(controller.pendingOpen)
        XCTAssertEqual(controller.consumeOpen(for: URL(string: "https://panels.example")!), .ticket("t_42"))
        XCTAssertNil(controller.consumeOpen(for: URL(string: "https://panels.example")!))
        controller.receivedTap(NotificationRouting.parse(payload))
        XCTAssertNil(controller.consumeOpen(for: URL(string: "https://other.example")!))
        XCTAssertNotNil(controller.routingError)
        XCTAssertNil(NotificationRouting.parse(["route": "/#/workspace/t_42"]))
        XCTAssertNil(NotificationRouting.parse(["server_url": "https://user:pass@panels.example", "route": "/#/review"]))
    }

    func testReplyRequiresOriginalConversationAndSupportedRecipient() throws {
        var payload: [AnyHashable: Any] = ["server_url": "https://panels.example", "reply": [
            "conversation_id": "c_original", "message_id": "c_original:7", "recipient_kind": "manager", "recipient_id": "m_original"
        ]]
        let reply = try XCTUnwrap(NotificationRouting.reply(payload))
        XCTAssertEqual(reply.conversationID, "c_original")
        XCTAssertEqual(reply.owner, .manager("m_original"))
        let work = try NotificationReplies.work(reply: reply, text: "Keep this conversation", notificationID: "push-1", selectedServer: reply.serverURL)
        XCTAssertEqual(work.message?.conversationId, "c_original")
        XCTAssertThrowsError(try NotificationReplies.work(reply: reply, text: "Reply", notificationID: "push-1", selectedServer: URL(string: "https://other.example")!))
        XCTAssertThrowsError(try NotificationReplies.work(reply: reply, text: " \n", notificationID: "push-1", selectedServer: reply.serverURL))
        payload["reply"] = ["recipient_kind": "manager", "recipient_id": "m_new"]
        XCTAssertNil(NotificationRouting.reply(payload), "A legacy alert cannot borrow the recipient's current conversation")
        payload["reply"] = ["conversation_id": "../other", "message_id": "source", "recipient_kind": "manager", "recipient_id": "m_original"]
        XCTAssertNil(NotificationRouting.reply(payload))
        payload["reply"] = ["conversation_id": "c_original", "message_id": "source", "recipient_kind": "retired", "recipient_id": "r_retired"]
        XCTAssertNil(NotificationRouting.reply(payload))
    }

    @MainActor func testReplyBeforeHomeSelectionDoesNotEnqueueWorkForPayloadOrigin() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let reply = NotificationReply(serverURL: URL(string: "https://other-server.invalid")!, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { nil }, postLocalNotification: { notices.append($0) })

        await controller.receivedReply(reply, text: "Private reply", notificationID: "unconfigured-push")

        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(reply.serverURL)).isEmpty)
        XCTAssertEqual(notices.count, 1)
        XCTAssertNil(notices.first?.content.userInfo["server_url"])
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor func testReplyWithoutValidDestinationPostsLocalFailureNotification() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let selected = URL(string: "https://reply-test.invalid")!
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        let invalid = NotificationRouting.reply(["server_url": selected.absoluteString, "reply": ["conversation_id": "../wrong"]])
        await controller.receivedReply(invalid, text: "Private reply", notificationID: "invalid-push")
        assertUnsentNotice(notices, selectedServer: selected)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(selected)).isEmpty)
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor func testReplyForAnotherServerPostsLocalFailureNotification() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let selected = URL(string: "https://reply-test.invalid")!
        let reply = NotificationReply(serverURL: URL(string: "https://other-server.invalid")!, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        await controller.receivedReply(reply, text: "Private reply", notificationID: "other-server-push")
        assertUnsentNotice(notices, selectedServer: selected)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(selected)).isEmpty)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(reply.serverURL)).isEmpty)
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor func testNotificationReplySaveFailurePostsLocalFailureWithoutDispatchableWork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        var fail = false
        let store = LocalStore(url: directory.appendingPathComponent("reply.store"), beforeSave: { if fail { throw CocoaError(.fileWriteUnknown) } })
        let outbox = Outbox(store: store)
        let selected = URL(string: "https://reply-test.invalid")!
        let server = LocalStore.server(selected)
        try store.put(server: server, kind: "draft", id: "composer", data: Data("Unfinished draft".utf8))
        let reply = NotificationReply(serverURL: selected, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        fail = true
        await controller.receivedReply(reply, text: "Private reply", notificationID: "save-failure-push")
        assertUnsentNotice(notices, selectedServer: selected)
        XCTAssertTrue(try store.outgoing.allSummaries(server: server).isEmpty)
        XCTAssertEqual(store.draft(server: server, id: "composer"), "Unfinished draft")
        XCTAssertNotNil(store.outgoingError)
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor private func assertUnsentNotice(_ requests: [UNNotificationRequest], selectedServer: URL,
                                              file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(requests.count, 1, file: file, line: line)
        guard let notice = requests.first else { return }
        XCTAssertEqual(notice.content.title, "Reply not sent", file: file, line: line)
        XCTAssertEqual(notice.content.body, "Your reply was not sent. Open Panels to reply.", file: file, line: line)
        XCTAssertNil(notice.trigger, "The failure notice must appear immediately", file: file, line: line)
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.serverURL, selectedServer, file: file, line: line)
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.destination, .review(ticketID: nil), file: file, line: line)
        XCTAssertFalse(notice.content.body.contains("Private reply"), file: file, line: line)
        XCTAssertFalse(notice.content.body.contains("fileWriteUnknown"), file: file, line: line)
        XCTAssertNil(notice.content.userInfo["reply"], file: file, line: line)
    }

    func testRegistrationEncodesNativeContractAndSurfacesRejection() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [NativePushURLProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let device = NativePushRegistration(deviceToken: "0011aaff", bundleId: "app.panels.ios.pios-notify", environment: "development")
        try await NativePushAPI(client: APIClient(baseURL: URL(string: "https://push-stub.invalid")!, session: session)).register(device)
        let api = NativePushAPI(client: APIClient(baseURL: URL(string: "https://push-stub.invalid")!, session: session))
        let version = try await api.registerForLiveActivity(device)
        XCTAssertEqual(version, 7)
        let response = try await api.reportLiveActivity(device, LiveActivityTokens(), registrationVersion: version, revision: 1, observedGeneration: 0)
        XCTAssertEqual(response.generation, 1)
        XCTAssertTrue(response.applied)
        try await api.unregister(device)
        do {
            try await NativePushAPI(client: APIClient(baseURL: URL(string: "https://rejected.invalid")!, session: session)).register(device)
            XCTFail("A refused registration must not be reported as connected")
        } catch let error as APIError { XCTAssertEqual(error.status, 503) }
    }
}

private final class NativePushURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
        }
        if request.url?.path == "/api/notifications/apns/live-activity" {
            guard let payload = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                  payload["registration_version"] as? Int == 7,
                  payload["revision"] as? Int == 1,
                  payload["observed_generation"] as? Int == 0,
                  payload["selected_activity_id"] is NSNull,
                  payload["update_token"] is NSNull,
                  (payload["activities"] as? [Any])?.isEmpty == true else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"registered":true,"applied":true,"generation":1}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        guard ["PUT", "DELETE"].contains(request.httpMethod ?? ""), request.url?.path == "/api/notifications/apns/devices",
              request.value(forHTTPHeaderField: "Content-Type") == "application/json",
              let payload = try? JSONSerialization.jsonObject(with: body) as? [String: String],
              payload == ["device_token": "0011aaff", "bundle_id": "app.panels.ios.pios-notify", "environment": "development"] else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        let status = request.url?.host == "rejected.invalid" ? 503 : 200
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"registered":true,"registration_version":7}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Reuses the existing host's URLProtocol boundary, with responses held until the test releases them.
private final class SerialLiveActivityURLProtocol: URLProtocol, @unchecked Sendable {
    struct Report: Sendable {
        let transport: SerialLiveActivityURLProtocol
        let body: Data
        var fields: [String: Any] {
            (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        }
    }
    private struct State: Sendable {
        var reports: [Report] = []
        var registrations = 0
    }
    private static let state = OSAllocatedUnfairLock(initialState: State())
    static var reports: [Report] { state.withLock { $0.reports } }
    static var registrations: Int { state.withLock { $0.registrations } }
    static func reset() { state.withLock { $0 = State() } }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
        }
        if request.url?.path == "/api/notifications/apns/devices" {
            let version = Self.state.withLock { state in
                state.registrations += 1
                return state.registrations
            }
            complete(body: #"{"registered":true,"registration_version":\#(version)}"#)
        } else {
            let report = Report(transport: self, body: body)
            Self.state.withLock { $0.reports.append(report) }
        }
    }

    func complete(generation: Int) {
        complete(body: #"{"registered":true,"applied":true,"generation":\#(generation)}"#)
    }
    private func complete(body: String) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
