import Foundation
import os
import XCTest
@testable import Panels

/// These cases cover native projection and owner-write boundaries. Existing resource
/// and outbox suites do not exercise update routes or retained machine targets.
@MainActor final class UpdateTests: XCTestCase {
    private func status(_ changes: [String: Any] = [:]) throws -> PanelsUpdateStatus {
        var value: [String: Any] = [
            "state": "available", "allowed_actions": ["update", "retry"], "app_sha": "running-sha",
            "available": ["app_sha": "offered-sha"],
            "attempt": ["attempt_id": "new-attempt", "state": "failed", "interruption": ["stops_agents": true, "agents": ["Earlier worker"], "machine_ids": []]],
            "interruption": ["stops_agents": false, "agents": [], "machine_ids": []],
            "machines": [["machine_id": "machine-uuid", "name": "Studio", "state": "failed", "present": true, "attempt_id": "old-attempt", "can_retry": true]],
            "available_machines": [["machine_id": "machine-uuid", "name": "Studio", "state": "available", "present": true, "can_retry": false]],
            "client_versions": [["kind": "ios", "device_id": "phone", "build": 1]]
        ]
        value.merge(changes) { _, new in new }
        return try APIClient.decoder().decode(PanelsUpdateStatus.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private var api: APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [UpdateProtocol.self]
        return APIClient(baseURL: URL(string: "https://updates.invalid")!, session: URLSession(configuration: config))
    }
    override func setUp() { UpdateProtocol.state.withLock { $0 = .init() } }
    private func awaitRequests(_ count: Int) async throws {
        for _ in 0..<200 {
            if UpdateProtocol.state.withLock({ $0.requests.count >= count }) { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("The controlled update request did not reach its transport boundary")
    }

    /// The server owns the card's words (`server/environments/updates/logic/card.test.ts`).
    /// The iPhone must decode them, and still read a server older than the card.
    func testCardFromTheServerDrivesTheWordsAndAnOlderServerKeepsTheButtons() throws {
        let card: [String: Any] = [
            "title": "Machine update needs attention", "tone": "wrong", "detail": "Couldn’t confirm the latest version.",
            "action": NSNull(), "track": false, "warnings": ["Your iPhone needs the TestFlight update first."],
            "impact": ["sentence": "This update stops your agents", "agents": ["Earlier worker"]],
            "machines": [["machine_id": "machine-uuid", "name": "Studio", "state": "failed", "present": true,
                          "attempt_id": "old-attempt", "can_retry": true, "label": "Update failed"]]
        ]
        let drawn = try status(["card": card])
        XCTAssertEqual(drawn.title, "Machine update needs attention")
        XCTAssertTrue(drawn.needsAttention)
        XCTAssertEqual(drawn.card?.impact?.agents, ["Earlier worker"])
        XCTAssertEqual(drawn.card?.warnings, ["Your iPhone needs the TestFlight update first."])
        XCTAssertEqual(drawn.card?.machines.first?.label, "Update failed")
        XCTAssertEqual(drawn.card?.machines.first?.attemptId, "old-attempt")
        let older = try status()
        XCTAssertNil(older.card)
        XCTAssertFalse(older.needsAttention)
        XCTAssertEqual(older.allowedActions, ["update", "retry"], "An older server still offers its presses")
    }
    func testForegroundStatusReadsContinueAfterUnchangedAnswers() async throws {
        let idle: [String: Any] = ["state": "up_to_date", "allowed_actions": [], "app_sha": "running",
                                  "machines": [], "available_machines": [], "client_versions": [],
                                  "interruption": ["stops_agents": false, "agents": [], "machine_ids": []]]
        let idleData = try JSONSerialization.data(withJSONObject: idle)
        var active = idle
        active["state"] = "updating"
        let activeData = try JSONSerialization.data(withJSONObject: active)
        UpdateProtocol.state.withLock { $0.readData = idleData }
        let resources = ResourceOwner(api: api)
        let handle = resources.handle(UpdateResources.status)
        await handle.refresh()
        var intervals: [TimeInterval] = []
        await UpdateStatusRefresh.follow(current: { handle.value }, refresh: { await handle.refresh() }, wait: { interval in
            intervals.append(interval)
            if intervals.count == 4 { throw CancellationError() }
            if intervals.count == 3 { UpdateProtocol.state.withLock { $0.readData = activeData } }
        })
        XCTAssertEqual(intervals, [30, 30, 30, 3])
        XCTAssertEqual(handle.value?.state, "updating")
        XCTAssertEqual(UpdateProtocol.state.withLock { $0.requests.count }, 4, "Unchanged bytes cannot stop later update reads")
        resources.stop()
    }
    func testKnownRestartOutlivesTheDeadlineUntilTheServerSettlesIt() throws {
        let actions = UpdateActionsState()
        let active = try status(["state": "updating", "deadline_at": "1970-01-01T00:02:00Z"])
        let before = Date(timeIntervalSince1970: 119), after = Date(timeIntervalSince1970: 120)
        XCTAssertEqual(actions.cover(active, connected: false, now: before)?.phase, .updating)
        XCTAssertEqual(actions.cover(active, connected: false, now: after)?.phase, .late)
        XCTAssertEqual(actions.cover(active, connected: true, now: after)?.phase, .updating)
        XCTAssertEqual(actions.cover(try status(["state": "updating"]), connected: false, now: after)?.phase, .updating)
        XCTAssertNil(actions.cover(try status(), connected: false, now: after))
        let failed = try status(["state": "failed"])
        XCTAssertEqual(actions.cover(failed, connected: true)?.phase, .failed)
        XCTAssertEqual(actions.cover(failed, connected: true)?.lead, "", "An older server without a settled outcome cannot assert restoration")
        actions.proceed(failed)
        XCTAssertNil(actions.cover(failed, connected: true))
    }
    func testUpdateRoutesUseCapturedOfferAndMachineOwnedAttemptWithIdentityHeaders() async throws {
        let snapshot = try status()
        try await api.performUpdate(.install, status: snapshot)
        try await api.performUpdate(.retryServer, status: snapshot)
        try await api.performUpdate(.retryMachine(try XCTUnwrap(snapshot.machines.first)), status: snapshot)
        let requests = UpdateProtocol.state.withLock { $0.requests }
        XCTAssertEqual(requests[2].url?.absoluteString, "https://updates.invalid/api/updates/attempts/old-attempt/machines/machine-uuid/retry")
        XCTAssertEqual(requests.map { $0.url!.path }, ["/api/updates/install", "/api/updates/attempts/new-attempt/retry", "/api/updates/attempts/old-attempt/machines/machine-uuid/retry"])
        XCTAssertEqual(try JSONSerialization.jsonObject(with: try XCTUnwrap(requests[0].httpBody)) as? [String: String], ["app_sha": "offered-sha"])
        for request in requests {
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Panels-App-SHA"), "running-sha")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Panels-iOS-Build"), NativeBuildGate.build)
            XCTAssertTrue(request.value(forHTTPHeaderField: "X-Panels-Client")?.contains("ios") == true)
        }
        let reserved = try status(["machines": [["machine_id": "machine/a?b", "name": "Studio", "state": "failed", "present": true, "attempt_id": "attempt/a?b", "can_retry": true]]])
        try await api.performUpdate(.retryMachine(try XCTUnwrap(reserved.machines.first)), status: reserved)
        let encoded = try XCTUnwrap(UpdateProtocol.state.withLock { $0.requests.last?.url })
        XCTAssertTrue(encoded.absoluteString.contains("attempt%2Fa%3Fb/machines/machine%2Fa%3Fb/retry"))
        XCTAssertFalse(encoded.absoluteString.contains("%252F"))
    }
    func testOlderHomeBlocksLiveReadsAndShareButTheUpdateCanRestoreAccess() async throws {
        let gate = HomeCompatibility(minimum: 2)
        var app = api
        app.homeCompatibility = gate
        let share = ShareClient(baseURL: app.baseURL, session: app.session, homeCompatibility: gate)
        let socket = LiveSocket(api: app)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let local = LocalStore(url: directory.appendingPathComponent("test.store"))
        let outbox = Outbox(store: local)
        let server = LocalStore.server(app.baseURL)
        let pending = ConversationSend(conversationId: nil, content: [.init(text: "Queued")],
                                       senderMessageId: "queued-before-update", sentAtUnixMilliseconds: 0)
        try outbox.save(PendingWork(id: pending.senderMessageId, created: .now, kind: .message,
                                    owner: .chief, message: pending), server: server)

        await outbox.drain(api: app)
        let saved = try XCTUnwrap(outbox.entries(server).first)
        XCTAssertEqual(saved.state, .waiting)
        XCTAssertEqual(saved.message?.senderMessageId, pending.senderMessageId)

        var changes = await socket.changes().makeAsyncIterator()
        do {
            _ = try await changes.next()
            XCTFail("The legacy home must not open the live socket")
        } catch let error as APIError {
            XCTAssertEqual(error.message, HomeCompatibility.message)
        }
        XCTAssertTrue(gate.requiresUpdate)
        do {
            _ = try await app.responseData("/api/tickets")
            XCTFail("The legacy home must not receive ordinary reads")
        } catch let error as APIError {
            XCTAssertTrue(error.isUpdateRequired)
        }
        let send = ConversationSend(conversationId: nil, content: [.init(text: "Draft")],
                                    senderMessageId: "saved-share", sentAtUnixMilliseconds: 0)
        do {
            _ = try await share.sendConversation(.chief, message: send)
            XCTFail("The legacy home must not receive a share")
        } catch let error as APIError {
            XCTAssertTrue(error.isUpdateRequired)
        }

        _ = try await app.responseData("/api/updates")
        try await app.performUpdate(.install, status: status())
        XCTAssertEqual(UpdateProtocol.state.withLock { $0.requests.compactMap { $0.url?.path } },
                       ["/api/meta", "/api/meta", "/api/meta", "/api/updates", "/api/updates/install"])

        UpdateProtocol.state.withLock { $0.metadata = Data(#"{"ios_home_compatibility_level":2}"#.utf8) }
        try await app.requireCompatibleHome(gate, session: app.session, fresh: true)
        XCTAssertFalse(gate.requiresUpdate)
        _ = try await app.responseData("/api/tickets")
        XCTAssertEqual(UpdateProtocol.state.withLock { $0.requests.suffix(2).compactMap { $0.url?.path } },
                       ["/api/meta", "/api/tickets"])
    }

    func testDuplicatePressAndUncertainResultNeverReplayWriteAndOldServerCannotChangeNewState() async throws {
        let snapshot = try status()
        let actions = UpdateActionsState()
        UpdateProtocol.state.withLock { $0.hold = true; $0.failure = true; $0.networkFailure = true }
        var refreshes = 0
        let first = Task { await actions.perform(.install, status: snapshot, api: api) { refreshes += 1 } }
        try await awaitRequests(1)
        XCTAssertTrue(actions.inFlight)
        await actions.perform(.install, status: snapshot, api: api) { refreshes += 1 }
        XCTAssertEqual(UpdateProtocol.state.withLock { $0.requests.count }, 1)
        UpdateProtocol.release()
        await first.value
        XCTAssertNotNil(actions.error, "A lost response keeps the action outcome explicit")
        XCTAssertFalse(actions.inFlight)
        XCTAssertEqual(refreshes, 1)
        XCTAssertEqual(UpdateProtocol.state.withLock { $0.requests.count }, 1, "Refresh and return to the route cannot replay an update")

        XCTAssertTrue(actions.starting(snapshot), "An uncertain response keeps the update visible until status answers")
        actions.reset()
        UpdateProtocol.state.withLock { $0.hold = true; $0.networkFailure = false }
        let oldServer = Task { await actions.perform(.retryServer, status: snapshot, api: api) { refreshes += 1 } }
        try await awaitRequests(2)
        actions.reset() // AppStore calls this before it configures another server.
        UpdateProtocol.release()
        await oldServer.value
        XCTAssertNil(actions.error)
        XCTAssertFalse(actions.inFlight)
        XCTAssertEqual(refreshes, 1, "An old server completion cannot refresh the new server")
    }
}

private struct UpdateFixture {
    var requests: [URLRequest] = []
    var hold = false
    var failure = false
    var networkFailure = false
    var metadata = Data("{}".utf8)
    var readData = Data("{}".utf8)
    var held: UpdateProtocol?
}
private final class UpdateProtocol: URLProtocol, @unchecked Sendable {
    static let state = OSAllocatedUnfairLock(initialState: UpdateFixture())
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "updates.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var captured = request
        if captured.httpBody == nil, let stream = captured.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var bytes = [UInt8](repeating: 0, count: 1024)
            var body = Data()
            while stream.hasBytesAvailable {
                let count = stream.read(&bytes, maxLength: bytes.count)
                if count <= 0 { break }
                body.append(contentsOf: bytes.prefix(count))
            }
            captured.httpBody = body
        }
        let requestSnapshot = captured
        let hold = Self.state.withLock { state in
            state.requests.append(requestSnapshot)
            if state.hold { state.held = self }
            return state.hold
        }
        if !hold { finish() }
    }
    static func release() {
        let held = state.withLock { state in let held = state.held; state.held = nil; state.hold = false; return held }
        held?.finish()
    }
    private func finish() {
        if Self.state.withLock({ $0.networkFailure }) {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        let failed = Self.state.withLock { $0.failure }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: failed ? 409 : 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        if request.httpMethod == "GET" {
            client?.urlProtocol(self, didLoad: Self.state.withLock { request.url?.path == "/api/meta" ? $0.metadata : $0.readData })
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        client?.urlProtocol(self, didLoad: Data((failed ? "{\"detail\":\"This update changed. Read the status and try again.\"}" : "{}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
