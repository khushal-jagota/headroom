import XCTest
@testable import Panels

final class WorkerScreenTests: XCTestCase {
    private func worker(_ changes: [String: Any] = [:]) throws -> ManagerTicket {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "manager", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "manager", withExtension: "json"))
#endif
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let tickets = try XCTUnwrap(root["tickets"] as? [[String: Any]])
        var row = try XCTUnwrap(tickets.first)
        row.merge(changes) { _, new in new }
        return try APIClient.decoder().decode(ManagerTicket.self, from: JSONSerialization.data(withJSONObject: row))
    }

    func testPageSectionsAndAttentionPriorityMatchWeb() throws {
        XCTAssertEqual(try worker(["machine_id": "mac-exact"]).machineId, "mac-exact", "Manager rows preserve the machine ID for the shared label")
        // The server places every Ticket in one group (server/navigation/views/logic.test.ts).
        // The iPhone names the group it was sent, and nothing else decides it.
        let named: [(String, WorkerGroup)] = [
            ("awaiting_approval", .approval), ("awaiting_answer", .answer), ("assigned", .yours),
            ("errored", .errored), ("agent", .agent), ("status_awaiting_approval", .agentApproval),
            ("empty", .empty), ("blocked", .blocked), ("backlog", .backlogged), ("done", .done)
        ]
        for (group, expected) in named {
            XCTAssertEqual(WorkerGroup.classify(try worker(["group": group, "awaiting_approval": true])), expected, group)
        }
    }

    // A Ticket parked for an agent while its turn still runs: the iPhone used to say Agent owned
    // while the sidebar said Awaiting an agent's approval. It now shows the server's group.
    func testAgentProposalDuringATurnReadsAsAwaitingTheAgent() throws {
        let parked = try worker(["group": "status_awaiting_approval", "ticket_status": "awaiting_approval", "agent_state": "working",
                                 "awaiting_agent_approval": true])
        XCTAssertEqual(WorkerGroup.classify(parked), .agentApproval)
    }

    func testRowMarkResolvesCompetingSignalsWithoutChangingTheGroup() throws {
        var row = try worker(["group": "assigned", "locale": "vps", "awaiting_approval": true,
                              "conversation_signal": ["working": true, "message_for_owner": true]])
        func mark() -> TicketRowMark? { TicketRowMark.visible(for: row, health: nil) }
        XCTAssertEqual(mark(), .message)
        row.conversationSignal = ConversationSignal(activity: .working, messageForOwner: false)
        XCTAssertEqual(mark(), .review)
        row.awaitingApproval = false
        XCTAssertEqual(mark(), .paired)
        row.group = "status_awaiting_approval"
        row.awaitingAgentApproval = true
        XCTAssertEqual(mark(), .working)
        row.locale = "external"
        XCTAssertNil(mark())
        row.conversationSignal = nil
        XCTAssertEqual(mark(), .agentReview)
        row.awaitingAgentApproval = false
        row.agentState = "setting_up"
        XCTAssertNil(mark())
        row.locale = "vps"
        XCTAssertEqual(mark(), .settingUp)
        row.stage = "done"
        XCTAssertNil(mark())
    }

    func testWorkerOrderUsesActivityBeforeTitleAndPreservesSignal() throws {
        let older = try worker(["id": "older", "title": "A", "activity_at": 1])
        let newer = try worker(["id": "newer", "title": "Z", "activity_at": 2, "conversation_signal": ["working": true, "message_for_owner": true]])
        XCTAssertEqual(WorkerGroup.ordered([older, newer]).map(\.id), ["newer", "older"])
        XCTAssertTrue(try XCTUnwrap(newer.conversationSignal).messageForOwner)
        // An older server sends only the signal; a current one sends the activity beside it.
        XCTAssertEqual(newer.conversationSignal?.activity, .working)
        let waiting = try worker(["conversation_signal": ["working": true, "message_for_owner": false], "conversation_activity": "waiting_for_you"])
        XCTAssertEqual(waiting.conversationSignal?.activity, .waitingForYou)
        XCTAssertEqual(waiting.conversationSignal?.working, true)
    }

    func testRecapRequestContractAndNonDeliveryAreNotSuccess() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        let accepted = try await api.requestRecap(target: Principal(kind: "chief", id: "chief"))
        XCTAssertTrue(accepted.accepted)
        XCTAssertNil(accepted.note)
        let refused = try await api.requestRecap(target: Principal(kind: "manager", id: "refused"))
        XCTAssertFalse(refused.accepted)
        XCTAssertEqual(refused.note, "Not delivered · backend did not start")
        let uncertain = try await api.requestRecap(target: Principal(kind: "manager", id: "uncertain"))
        XCTAssertFalse(uncertain.accepted)
        XCTAssertNil(uncertain.note, "An uncertain delivery shows no connection note")
    }

    func testApprovedPageActionsUseExistingWriteContracts() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        try await api.setManagerSettled("manager", settled: true)
    }

    func testHolderRefreshRetainsLoadedWindowAndScopesEveryPage() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        for holder in [PageHolder.chief, .manager("holder")] {
            let result = try await api.holderTickets(holder, filter: .done, through: 30)
            XCTAssertEqual(result.tickets.map(\.id), ["first", "second"])
            XCTAssertEqual(result.page.offset, 30)
            XCTAssertNil(result.page.nextOffset)
        }
    }
}

/// An in-process transport only: any unexpected URL, verb, body or scope fails.
private final class WorkerScreenMockProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    private func bodyObject() throws -> [String: Any] {
        let body: Data
        if let value = request.httpBody { body = value }
        else if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var collected = Data(); var bytes = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&bytes, maxLength: bytes.count)
                guard count >= 0 else { throw URLError(.cannotDecodeRawData) }
                if count == 0 { break }
                collected.append(contentsOf: bytes.prefix(count))
            }
            body = collected
        } else { throw URLError(.badServerResponse) }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }
    override func startLoading() {
        do {
            guard let url = request.url, url.host == "panels.invalid" else { throw URLError(.badURL) }
            let data: Data
            if url.path == "/api/recap-requests" {
                guard request.httpMethod == "POST", request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                let object = try bodyObject()
                let target = try XCTUnwrap(object["target"] as? [String: String])
                guard Set(object.keys) == ["target"], Set(target.keys) == ["kind", "id"] else { throw URLError(.badServerResponse) }
                switch (target["kind"], target["id"]) {
                case ("chief", "chief"): data = Data(#"{"fate":"queued","queue_position":1}"#.utf8)
                case ("manager", "refused"): data = Data(#"{"fate":"refused","refusal_reason":"backend_did_not_start"}"#.utf8)
                case ("manager", "uncertain"): data = Data(#"{"fate":"uncertain"}"#.utf8)
                default: throw URLError(.badServerResponse)
                }
            } else if url.path.hasPrefix("/api/managers/") {
                let object = try XCTUnwrap(try bodyObject() as? [String: AnyHashable])
                let valid: Bool
                switch (url.path, request.httpMethod) {
                case ("/api/managers/manager/settled", "PATCH"): valid = object == ["settled": true]
                default: valid = false
                }
                guard valid, request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                data = Data("{}".utf8)
            } else if url.path == "/api/tickets" {
                let query = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
                guard request.httpMethod == "GET", ["chief", "manager"].contains(query["manager_kind"] ?? ""),
                      query["manager_kind"] != "manager" || query["manager_id"] == "holder", query["stage"] == "done", query["include_terminal"] == "true" else { throw URLError(.badServerResponse) }
#if SWIFT_PACKAGE
                let fixture = try XCTUnwrap(Bundle.module.url(forResource: "tickets", withExtension: "json", subdirectory: "Fixtures"))
#else
                let fixture = try XCTUnwrap(Bundle(for: WorkerScreenTests.self).url(forResource: "tickets", withExtension: "json"))
#endif
                let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
                var row = try XCTUnwrap((root["tickets"] as? [[String: Any]])?.first)
                let offset = query["offset"] == "30" ? 30 : 0
                row["id"] = offset == 0 ? "first" : "second"
                data = try JSONSerialization.data(withJSONObject: ["tickets": [row], "page": ["match_count": 2, "return_count": 1, "offset": offset, "limit": 30, "complete": offset == 30, "next_offset": offset == 0 ? 30 : NSNull()]])
            } else { throw URLError(.badURL) }
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
}
