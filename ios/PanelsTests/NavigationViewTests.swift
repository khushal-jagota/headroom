import XCTest
@testable import Panels

/// Fixtures transcribe web/tests/support/navigation/fixtures.ts and the synthetic
/// records of web/tests/navigation-*.test.ts and workspace-rail-projection.test.ts,
/// so the phone's derivation is checked against the cases desktop already pins.
final class NavigationViewTests: XCTestCase {
    // MARK: Frame application (web/src/lib/navigation/views/applyFrame.ts)

    func testActiveManagersKeepRailWindowOrderAcrossReplacement() throws {
        func manager(_ id: String, createdAt: Int) -> [String: Any] {
            var record = sourceManager
            record["id"] = id
            record["value"] = (record["value"] as! [String: Any]).merging(["created_at": createdAt]) { $1 }
            return record
        }
        let records = [manager("first-created", createdAt: 1), manager("dependency", createdAt: 0),
                       manager("last-created", createdAt: 3), manager("middle-created", createdAt: 2), project("project", "Project")]
        for ids in [["middle-created", "last-created", "first-created"], ["first-created", "middle-created", "last-created"]] {
            let window = viewWindow("rail_parents", members: ids.map { ["kind": "manager", "id": $0] })
            let current = try snapshot(records, windows: [window])
            let rows = try XCTUnwrap(NavigationPresentation(current.content.records).workspaceManagers(in: current))
            XCTAssertEqual(rows.map(\.id), ids, "The Sidebar receives window order, independent of record and creation order")
        }
    }

    func testSettledWindowKeepsLeanMembersAndSignalsFromItsOwnSnapshot() throws {
        let first: [String: Any] = ["kind": "manager", "id": "first", "value": ["title": "First", "created_at": 1, "updated_at": 2, "settled": true, "conversation_id": "c"]]
        let second: [String: Any] = ["kind": "manager", "id": "second", "value": ["title": "Second", "created_at": 2, "updated_at": 3, "settled": true, "conversation_id": NSNull()]]
        let window = viewWindow("settled", members: [["kind": "manager", "id": "second"], ["kind": "manager", "id": "first"]])
        let initial = try snapshot([first, second, parentManager(), conversation("c")], windows: [window])
        let rows = try XCTUnwrap(NavigationPresentation(initial.content.records).workspaceSettledManagers(in: initial))
        XCTAssertEqual(rows.map(\.id), ["second", "first"], "Window membership excludes another loaded Manager and owns order")
        XCTAssertEqual(rows.last?.project, "", "Lean records do not invent a project")
        XCTAssertEqual(rows.last?.conversationSignal?.messageForOwner, true)
        let read = try snapshot([first, second, parentManager(), conversation("c", message: false)], windows: [window])
        let updated = try XCTUnwrap(NavigationPresentation(read.content.records).workspaceSettledManagers(in: read))
        XCTAssertEqual(updated.last?.conversationSignal?.messageForOwner, false)
    }

    func testFramesApplyCheckpointPatchAndRefuseGaps() throws {
        let lean: [String: Any] = ["kind": "manager", "id": "settled", "value": ["title": "Settled", "created_at": 1, "updated_at": 1, "settled": true, "conversation_id": "c"]]
        let initial = try snapshot([project("p", "one"), conversation("c"), lean])
        XCTAssertEqual(NavigationPresentation(initial.content.records).managers.count, 0, "A settled-only row is not a full manager")

        let checkpoint = try frame(["event": "checkpoint", "previous_coverage": coverage("0"), "coverage": coverage("1"), "content_version": "one"])
        let advanced = try NavigationViewFrames.apply(initial, checkpoint).get()
        XCTAssertEqual(advanced.coverage.revision, "1")
        XCTAssertEqual(advanced.contentVersion, "one")
        XCTAssertEqual(advanced.content.records.count, 3)

        var full = lean
        full["value"] = ["title": "Settled", "created_at": 1, "updated_at": 1, "settled": true, "conversation_id": "c", "recap": "Retained for selection", "recap_preview": "Retained", "project_id": "p", "recap_reference": NSNull()]
        let window = viewWindow("rail_parents", members: [["kind": "manager", "id": "settled"]])
        let patch = try frame(["event": "patch", "previous_coverage": coverage("1"), "coverage": coverage("2"), "content_version": "full", "previous_content_version": "one",
                               "upserts": [full], "evictions": [["kind": "conversation", "id": "c"]], "windows": [window], "counts": counts(review: 3)])
        let promoted = try NavigationViewFrames.apply(advanced, patch).get()
        XCTAssertEqual(promoted.content.records.map(\.key.kind), ["project", "manager"], "Eviction removes; an upsert replaces its key in place")
        XCTAssertEqual(promoted.content.counts.review, 3)
        XCTAssertEqual(promoted.window("rail_parents")?.members.map(\.id), ["settled"])
        let presentation = NavigationPresentation(promoted.content.records)
        XCTAssertEqual(presentation.managersById["settled"]?.recap, "Retained for selection")
        XCTAssertEqual(presentation.managersById["settled"]?.project, "one")

        // Any discontinuity requires a fresh snapshot.
        XCTAssertEqual(refusal(NavigationViewFrames.apply(advanced, try frame(["event": "checkpoint", "previous_coverage": coverage("1"), "coverage": coverage("2"), "content_version": "other"]))), .checkpointChangedContent)
        XCTAssertEqual(refusal(NavigationViewFrames.apply(promoted, patch)), .obsolete, "A patch from an older coverage revision")
        let gap = try frame(["event": "patch", "previous_coverage": coverage("2"), "coverage": coverage("3"), "content_version": "later", "previous_content_version": "missed",
                             "upserts": [], "evictions": [], "windows": [], "counts": counts()])
        XCTAssertEqual(refusal(NavigationViewFrames.apply(promoted, gap)), .contentGap)
        var foreign = try frame(["event": "checkpoint", "previous_coverage": coverage("2"), "coverage": coverage("3"), "content_version": "full"], session: "replaced")
        XCTAssertEqual(refusal(NavigationViewFrames.apply(promoted, foreign)), .obsolete, "Another delivery authority")
        foreign = try frame(["event": "checkpoint", "previous_coverage": coverage("2"), "coverage": coverage("3"), "content_version": "full"])
        XCTAssertEqual(refusal(NavigationViewFrames.apply(nil, foreign)), .obsolete)
        let reset = try APIClient.decoder().decode(ViewFrame.self, from: Data(#"{"event":"reset","wire_version":3,"view_id":"view","scope_generation":0,"reason":"overflow"}"#.utf8))
        XCTAssertEqual(refusal(NavigationViewFrames.apply(promoted, reset)), .reset("overflow"))
    }

    @MainActor func testCurrentOwnerReferencesDistinguishUnknownFromClearedAndReplacement() async throws {
        let base = URL(string: "https://owner-references-\(UUID().uuidString).invalid")!
        let unknown = AppStore(baseURL: base)
        let owners = [ConversationOwner.chief, .manager("item"), .ticket("source-ticket")]
        for owner in owners { XCTAssertNil(unknown.currentConversationID(owner)) }
        for expected in ["old", nil, "new"] as [String?] {
            var manager = sourceManager
            manager["value"] = (sourceManager["value"] as! [String: Any]).merging(["conversation_id": expected as Any? ?? NSNull()]) { $1 }
            let value = try snapshot([chiefRecord(expected), manager,
                sourceTicket(["conversation_id": expected as Any? ?? NSNull()]), project("project", "Project")])
            let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
            try await LocalStore.shared.cacheResponse(server: LocalStore.server(base),
                id: base.absoluteString + "/api/navigation/view/snapshot#latest", data: encoder.encode(value))
            let restored = AppStore(baseURL: base)
            for owner in owners {
                let current = try XCTUnwrap(restored.currentConversationID(owner), "The view carries this owner even when its link clears")
                XCTAssertEqual(current, expected)
            }
        }
    }

    // MARK: Ticket and manager facts (presentation.ts)

    /// The server decides each Ticket's group and flags; the phone copies them as sent.
    func testTicketCarriesTheServersDecision() throws {
        let source = sourceTicket(["ticket_status": "awaiting_approval", "blocked": true, "stage_ownership": "user",
                                   "group": "awaiting_approval", "awaiting_approval": true, "awaiting_agent_approval": false, "assigned": true, "agent_state": "working"])
        let records = [source, conversation("conversation"), sourceManager, project("project", "Project"), chiefRecord(nil), sourceAddress]
        let presentation = NavigationPresentation(try snapshot(records).content.records)
        let ticket = try XCTUnwrap(presentation.ticketsById["source-ticket"])
        XCTAssertEqual(ticket.group, "awaiting_approval")
        XCTAssertTrue(ticket.blocked); XCTAssertTrue(ticket.assigned); XCTAssertTrue(ticket.awaitingApproval); XCTAssertFalse(ticket.awaitingAgentApproval)
        XCTAssertEqual(ticket.agentState, "working")
        XCTAssertEqual(ticket.awaitingReply, true)
        XCTAssertEqual(ticket.signal, NavigationSignal(ConversationKnowledge(try conversationValue("conversation"))))
        // An older server sends no activity: its working signal reads as working.
        XCTAssertEqual(ticket.signal.activity, .working)
        let waiting = try APIClient.decoder().decode(ViewConversationValue.self, from: JSONSerialization.data(
            withJSONObject: conversation("waiting", activity: "waiting_for_you")["value"]!))
        XCTAssertEqual(waiting.attention.current?.activity, .waitingForYou)
        XCTAssertEqual(ticket.managerTitle, "Parent")
        XCTAssertEqual(ticket.project, "Project", "A Ticket's Project joins through its parent")
        XCTAssertEqual(presentation.managers.first?.updatedAt, 11)
        XCTAssertTrue(presentation.managers.first?.recap.hasPrefix("Full parent recap.") == true)

        let agentApproval = sourceTicket(["ticket_status": "awaiting_approval", "ceiling_holder": ["kind": "owner", "id": "another"],
                                          "group": "status_awaiting_approval", "awaiting_approval": false, "awaiting_agent_approval": true, "assigned": false, "agent_state": "working"])
        let parked = try XCTUnwrap(NavigationPresentation(try snapshot([agentApproval]).content.records).tickets.first)
        XCTAssertFalse(parked.awaitingApproval); XCTAssertTrue(parked.awaitingAgentApproval)
        XCTAssertEqual(parked.summary.group, "status_awaiting_approval")
        XCTAssertEqual(WorkerGroup.classify(parked.summary), .agentApproval)

    }

    func testTicketLocaleSurvivesDecodeAndMappingBeforeRuntimeMark() throws {
        // The canonical navigation Ticket fixture identifies its machine even when
        // the server supplies current conversation facts. The phone's executor
        // health still gates the Mac working mark; durable unread survives.
        let records = try snapshot([ticket(), conversation("a-conversation")]).content.records
        guard case .ticket(_, let decoded) = records[0] else { return XCTFail("Expected Ticket") }
        XCTAssertEqual(decoded.locale, "macos")
        let presented = try XCTUnwrap(NavigationPresentation(records).tickets.first)
        XCTAssertEqual(presented.locale, "macos")
        let summary = presented.summary
        XCTAssertEqual(summary.locale, "macos")
        XCTAssertEqual(summary.machineId, decoded.machineId, "The rail keeps the exact machine identity from its view record")
        // Risk: locale or a same-kind machine wins over exact identity, and a rename
        // leaves stale visible or VoiceOver text. Existing activity checks only gate marks.
        let machines = [MachineCatalog.Machine(machineId: "other", name: "Mac 2"),
                        MachineCatalog.Machine(machineId: decoded.machineId, name: "Mac 1")]
        XCTAssertEqual(TicketMachine.name(summary.locale, machineId: summary.machineId, machines: machines), "Mac 1")
        XCTAssertEqual(TicketMachine.name("vps", machineId: summary.machineId, machines: machines), "Mac 1", "Identity takes priority over locale")
        XCTAssertEqual(TicketMachine.unknownActivityText(summary.locale, machineId: summary.machineId, machines: machines), "Current activity on Mac 1 is unknown.")
        XCTAssertEqual(TicketMachine.accessibilityLabel("Worker", locale: summary.locale, machineId: summary.machineId, machines: machines, health: nil), "Worker, runs on Mac 1, current activity on Mac 1 is unknown")
        for id in [nil, "missing"] as [String?] {
            XCTAssertEqual(TicketMachine.name("macos", machineId: id, machines: machines), "Remote machine")
            XCTAssertEqual(TicketMachine.name("vps", machineId: id, machines: machines), "Home")
            XCTAssertEqual(TicketMachine.name(nil, machineId: id, machines: machines), "Machine")
            XCTAssertEqual(TicketMachine.unknownActivityText(nil, machineId: id, machines: machines), "Current activity is unknown.")
        }

        let unavailable = try XCTUnwrap(TicketMachine.signal(summary.conversationSignal, locale: summary.locale, health: nil))
        XCTAssertFalse(unavailable.working)
        XCTAssertTrue(unavailable.messageForOwner)
        let ready = ExecutorHealth(mode: "remote", identity: .init(executorIncarnation: "mac", connectionGeneration: 2), connectionState: "ready", lastContactAtMs: 1000)
        XCTAssertTrue(try XCTUnwrap(TicketMachine.signal(summary.conversationSignal, locale: summary.locale, health: ready)).working)

        XCTAssertFalse(TicketMachine.conversationActivityUnknown(nil, owner: .chief, health: nil))
        XCTAssertFalse(TicketMachine.conversationActivityUnknown(nil, owner: .manager("manager"), health: nil))
        XCTAssertTrue(TicketMachine.conversationActivityUnknown(nil, owner: .ticket("ticket"), health: ready))

        for locale in ["future-machine", nil] as [String?] {
            var record = ticket()
            var value = record["value"] as! [String: Any]
            value["locale"] = locale
            record["value"] = value
            let mapped = try XCTUnwrap(NavigationPresentation(try snapshot([record, conversation("a-conversation")]).content.records).tickets.first).summary
            XCTAssertEqual(mapped.locale, locale)
            let shown = try XCTUnwrap(TicketMachine.signal(mapped.conversationSignal, locale: mapped.locale, health: ready))
            XCTAssertFalse(shown.working, "Unknown machine identity grants no runtime authority")
            XCTAssertTrue(shown.messageForOwner)
        }
    }

    // MARK: Server-owned Review queue (/api/review/queue)

    /// Distinct risk: decoding `/api/review/queue` with `.convertFromSnakeCase` would mangle
    /// underscore conversation IDs in `skip_mark.messages` / `skip_mark.asks`, while plain JSON
    /// decoding must still decode `pending_ask` (both `user_input` and `credential_request`) and
    /// fail closed when `available` is false.
    func testReviewQueueDecodesServerOwnedCardsPreservesUnderscoreSkipKeysAndFailsClosed() throws {
        let userInputAsk: [String: Any] = [
            "kind": "user_input", "request_id": "request-1",
            "questions": [["question_id": "colour", "header": "Colour", "question": "Which colour?",
                           "options": [["label": "Blue", "description": "Calm"]], "multi_select": false, "allow_other": true]]
        ]
        let credentialAsk: [String: Any] = [
            "kind": "credential_request",
            "request": ["kind": "credential_request", "request_id": "cred-1", "name": "Panels_posthog",
                        "provider": "PostHog", "use": "Read usage.", "auth_kind": "fields", "header_name": NSNull(),
                        "fields": [["name": "API_KEY", "file": false]], "help": "Project settings.", "help_url": "https://posthog.com/docs",
                        "replacement": NSNull(), "state": "pending", "credential": NSNull(), "delivery": NSNull()]
        ]
        let payload: [String: Any] = [
            "available": true,
            "installation_id": "install-1",
            "running_worker_count": 2,
            "counts": ["new_entries": 2, "skipped_entries": 0, "new_cards": 3, "skipped_cards": 1],
            "entries": [
                [
                    "kind": "ticket", "id": "t_1", "title": "Ticket One", "stage": "needs_plan",
                    "waiting_since": 1, "skipped": false,
                    "skip_mark": ["proposal": ["identity": #"["t_1","plan","plan",2,1]"#, "order": [2, 1]],
                                  "messages": ["conv_worker_1": 7], "asks": ["conv_worker_1": 3]],
                    "proposal": [
                        "ticket_id": "t_1", "field": "plan", "title": "Ticket One", "waiting_since": 2,
                        "proposal_field": "plan", "proposal_revision": 1,
                        "identity": #"["t_1","plan","plan",2,1]"#, "skipped": true,
                        "skip_mark": ["proposal": ["identity": #"["t_1","plan","plan",2,1]"#, "order": [2, 1]], "messages": [:], "asks": [:]]
                    ],
                    "messages": [[
                        "conversation_id": "conv_worker_1", "address_id": "addr_1", "address_current": true,
                        "owner_kind": "ticket", "owner_id": "t_1", "title": "Ticket One",
                        "waiting_since": 1, "latest_sequence": 7, "owner_read_through_sequence": 2,
                        "recap": "Worker recap", "skipped": false,
                        "skip_mark": ["proposal": NSNull(), "messages": ["conv_worker_1": 7], "asks": [:]]
                    ]],
                    "ask": [
                        "conversation_id": "conv_worker_1", "address_id": "addr_1",
                        "owner_kind": "ticket", "owner_id": "t_1", "title": "Ticket One",
                        "waiting_since": 3, "recap": "Worker recap", "pending_ask": userInputAsk,
                        "skipped": false,
                        "skip_mark": ["proposal": NSNull(), "messages": [:], "asks": ["conv_worker_1": 3]]
                    ]
                ],
                [
                    "kind": "conversation", "id": "conv_chief_1", "address_id": "addr_chief",
                    "owner_kind": "chief", "owner_id": "chief", "title": "Chief of Staff",
                    "waiting_since": 4, "skipped": false,
                    "skip_mark": ["proposal": NSNull(), "messages": [:], "asks": ["conv_chief_1": 4]],
                    "message": NSNull(),
                    "ask": [
                        "conversation_id": "conv_chief_1", "address_id": "addr_chief",
                        "owner_kind": "chief", "owner_id": "chief", "title": "Chief of Staff",
                        "waiting_since": 4, "recap": "", "pending_ask": credentialAsk,
                        "skipped": false,
                        "skip_mark": ["proposal": NSNull(), "messages": [:], "asks": ["conv_chief_1": 4]]
                    ]
                ]
            ]
        ]
        let decoded = try ReviewQueueResponse.decode(JSONSerialization.data(withJSONObject: payload))
        let review = try XCTUnwrap(decoded.reviewResponse(current: true))
        XCTAssertEqual(review.runningWorkerCount, 2)
        XCTAssertEqual(review.entryTotal, 2)
        XCTAssertEqual(review.items.map(\.reviewItemType), ["proposal", "message", "ask", "ask"])
        XCTAssertEqual(review.items.map(\.serverSkipped), [true, false, false, false])
        XCTAssertEqual(review.items[0].proposalIdentity, #"["t_1","plan","plan",2,1]"#)
        XCTAssertEqual(review.items[1].skipMark?.messages["conv_worker_1"] ?? nil, 7, "Underscore conversation key must survive decode")
        XCTAssertEqual(review.items[2].skipMark?.asks["conv_worker_1"], 3)
        XCTAssertEqual(review.items[2].pendingAsk?.pendingUserInput?.requestId, "request-1")
        XCTAssertEqual(review.items[2].pendingAsk?.pendingUserInput?.questions.first?.options.map(\.label), ["Blue"])
        XCTAssertNil(review.items[3].pendingAsk, "Credential request is not a turn ask")
        XCTAssertEqual(review.items[3].keyRequest?.requestId, "cred-1")
        XCTAssertEqual(review.items[3].keyRequest?.helpUrl, "https://posthog.com/docs")
        // Badge subtracts a pending decision only when the Ticket has no other waiting message or ask.
        XCTAssertEqual(review.reviewBadge(count: 2, pendingDecisionTickets: ["t_1"]), 2)
        XCTAssertEqual(review.reviewBadge(count: 2, pendingDecisionTickets: ["t_other"]), 1)

        // Fail closed when the server says the queue is unavailable.
        let unavailableData = try JSONSerialization.data(withJSONObject: [
            "available": false, "installation_id": NSNull(), "running_worker_count": NSNull(), "counts": NSNull(), "entries": []
        ])
        let unavailable = try ReviewQueueResponse.decode(unavailableData)
        XCTAssertFalse(unavailable.available)
        XCTAssertNil(unavailable.reviewResponse(current: true))
    }

    // MARK: Request (owner.ts refreshDemand, read.py request)

    func testRequestSendsEveryFieldAndStaysWithinTheRowBudget() throws {
        let chiefChildren = ["active", "backlogged", "done"].map { filter -> ViewWindowRequest in
            var window = ViewWindowRequest(section: "children", owner: .chief, limit: 30); window.childFilter = filter; return window
        }
        let windows = [ViewWindowRequest(section: "settled", limit: 60)] + chiefChildren
            + (0..<8).map { ViewWindowRequest(section: "rail_tickets", owner: .manager("o\($0)"), limit: 60) }
        let initial = ViewRequest(windows: NavigationScope.baseWindows)
        let request = NavigationScope.request(demands: ["rail": windows], previous: initial)
        XCTAssertLessThanOrEqual(request.windows.reduce(0) { $0 + $1.limit }, 256)
        XCTAssertEqual(request.windows.filter { $0.section == "children" }.map(\.limit), [30, 30, 30])
        XCTAssertEqual(request.windows.first { $0.section == "settled" }?.limit, 60)
        XCTAssertEqual(request.scopeGeneration, 1)
        XCTAssertEqual(NavigationScope.request(demands: ["rail": windows], previous: request).scopeGeneration, 1, "An unchanged scope keeps its generation")

        let json = try JSONSerialization.jsonObject(with: Data(try request.encoded().utf8)) as! [String: Any]
        XCTAssertEqual(Set(json.keys), ["projection_version", "scope_generation", "locale", "selected", "selected_conversation_id", "windows"])
        XCTAssertTrue(json["selected"] is NSNull)
        XCTAssertEqual(json["projection_version"] as? Int, 8)
        let first = try XCTUnwrap((json["windows"] as! [[String: Any]]).first)
        XCTAssertEqual(Set(first.keys), ["section", "owner", "group", "child_filter", "anchor", "direction", "limit"])
        XCTAssertTrue(first["owner"] is NSNull); XCTAssertTrue(first["anchor"] is NSNull)
    }

    // MARK: Fixtures

    private let authority: [String: Any] = ["delivery_session_id": "delivery", "availability": ["state": "current", "generation": "1", "reason": NSNull()],
                                            "permit": ["scope": "signal-workspace", "runtime_epoch": "producer", "installation_id": "installed", "generation": "1"]]
    private func coverage(_ revision: String) -> [String: Any] {
        ["scope": "workspace", "schema_version": 11, "semantics": "attention-knowledge-v11-recap-freshness", "epoch": "e1", "revision": revision]
    }
    private func counts(review: Int = 0) -> [String: Any] { ["running_conversations": 1, "out_claims": 0, "review": review, "unread": 0, "settled": 0] }
    private func identity(_ event: String, session: String = "delivery") -> [String: Any] {
        var authority = self.authority; authority["delivery_session_id"] = session
        return ["event": event, "wire_version": 3, "projection_version": 8, "view_id": "view-0", "scope_generation": 0, "ordering_generation": "fixture", "authority": authority]
    }
    private func snapshot(_ records: [[String: Any]], windows: [[String: Any]] = []) throws -> ViewSnapshot {
        let value = identity("snapshot").merging(["coverage": coverage("0"), "content_version": "one", "mode": "current",
            "content": ["records": records, "windows": windows, "counts": counts()]]) { $1 }
        guard case .snapshot(let snapshot) = try frame(value) else { throw URLError(.cannotDecodeContentData) }
        return snapshot
    }
    private func frame(_ fields: [String: Any], session: String = "delivery") throws -> ViewFrame {
        let value = identity(fields["event"] as! String, session: session).merging(fields) { $1 }
        return try APIClient.decoder().decode(ViewFrame.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private func refusal(_ result: Result<ViewSnapshot, NavigationViewFrames.Refusal>) -> NavigationViewFrames.Refusal? {
        if case .failure(let refusal) = result { return refusal }
        return nil
    }
    private func viewWindow(_ section: String, members: [[String: Any]], total: Int? = nil) -> [String: Any] {
        ["window_id": section, "request": ["section": section, "owner": NSNull(), "group": "all", "child_filter": "all", "anchor": NSNull(), "direction": "after", "limit": 30],
         "members": members, "total": total ?? members.count, "previous": NSNull(), "next": NSNull(), "forward_overlap": NSNull(), "backward_overlap": NSNull()]
    }
    /// fixtures.ts conversation(): working, awaiting an answer, unread and failed by default.
    private func conversation(_ id: String, read: Int = 0, message: Bool = true, failure: Bool = true, unreadAt: Int = 1, awaiting: Bool = true, askAt: Int? = nil,
                              latestOwnerMessage: Int? = nil, pendingAsk: [String: Any]? = nil, activity: String? = nil) -> [String: Any] {
        var current: [String: Any] = ["signal": ["working": true, "message_for_owner": message], "awaiting_answer": awaiting, "last_turn_failed": failure]
        if let activity { current["activity"] = activity }
        var value: [String: Any] = ["first_unread_owner_message_at": message ? unreadAt as Any : NSNull(), "owner_read_through_sequence": read, "error_acknowledged_through_sequence": 0,
            "latest_ask_at": askAt as Any? ?? NSNull(),
            "attention": ["current": current,
                          "durable": ["message_for_owner": message, "last_turn_failed": failure]]]
        if let latestOwnerMessage { value["latest_owner_message_sequence"] = latestOwnerMessage }
        if let pendingAsk { value["pending_ask"] = pendingAsk }
        return ["kind": "conversation", "id": id, "value": value]
    }
    private func conversationValue(_ id: String) throws -> ViewConversationValue {
        try APIClient.decoder().decode(ViewConversationValue.self, from: JSONSerialization.data(withJSONObject: conversation(id)["value"]!))
    }
    private func project(_ id: String, _ name: String) -> [String: Any] { ["kind": "project", "id": id, "value": ["name": name]] }
    private func chiefRecord(_ conversation: String?) -> [String: Any] { ["kind": "chief", "id": "chief", "value": ["label": "Chief", "conversation_id": conversation as Any? ?? NSNull()]] }
    private func address(_ id: String, owner: (String, String), conversation: String, current: Bool, parent: (String, String)?) -> [String: Any] {
        ["kind": "address", "id": id, "value": ["owner_kind": owner.0, "owner_id": owner.1, "conversation_id": conversation, "current": current,
                                                "parent_kind": parent?.0 as Any? ?? NSNull(), "parent_id": parent?.1 as Any? ?? NSNull()]]
    }
    /// navigation-application.test.ts `ticket` and its parent.
    private func ticket(_ changes: [String: Any] = [:]) -> [String: Any] {
        let value: [String: Any] = ["title": "A", "recap": "", "recap_preview": "", "recap_updated_at": NSNull(), "recap_stage_changed": false, "machine_id": "ee17b608-a449-4966-a808-a791ba7df1c7", "worker_type": "coding", "stage_label": "Plan", "workflow_label": "Coding", "stage": "needs_plan",
            "ticket_status": "empty", "blocked": false, "created_at": 1, "updated_at": 1, "worker_step_claim_out": false, "deadline": NSNull(), "project_id": "p",
            "manager_kind": "manager", "manager_id": "parent", "conversation_id": "a-conversation", "is_backlogged": false, "ceiling": "needs_plan",
            "ceiling_holder": ["kind": "owner", "id": "owner"], "gating_field": "plan", "proposal_field": NSNull(), "proposal_revision": 0, "proposal_created_at": NSNull(),
            "stage_ownership": "worker", "terminal": false, "locale": "macos", "recap_reference": NSNull()]
        return ["kind": "ticket", "id": "a", "value": value.merging(changes) { $1 }]
    }
    private func parentManager(settled: Bool = false) -> [String: Any] {
        ["kind": "manager", "id": "parent", "value": ["title": "Parent", "recap": "", "recap_preview": "", "created_at": 1, "updated_at": 1, "project_id": "p", "settled": settled, "conversation_id": NSNull(), "recap_reference": NSNull()]]
    }
    /// workspace-rail-projection.test.ts `sourceTicket` and `sourceRecords`.
    private func sourceTicket(_ changes: [String: Any] = [:], id: String = "source-ticket") -> [String: Any] {
        let value: [String: Any] = ["title": "Source Ticket", "recap": "Full source recap.\n" + String(repeating: "Body continues. ", count: 20), "recap_preview": "Source recap", "recap_updated_at": NSNull(), "recap_stage_changed": false, "machine_id": "75a49e78-97de-4e28-8dc5-79646761c46f",
            "worker_type": "coding", "stage_label": "Implementation", "workflow_label": "Coding", "stage": "needs_implementation", "ticket_status": "empty", "blocked": false,
            "created_at": 1, "updated_at": 11, "worker_step_claim_out": false, "deadline": NSNull(), "project_id": "project", "manager_kind": "manager", "manager_id": "item",
            "conversation_id": "conversation", "is_backlogged": false, "ceiling": "needs_implementation", "ceiling_holder": ["kind": "owner", "id": "owner"],
            "gating_field": "implementation", "proposal_field": NSNull(), "proposal_revision": 0, "proposal_created_at": NSNull(), "stage_ownership": "worker",
            "terminal": false, "locale": "en", "recap_reference": NSNull()]
        return ["kind": "ticket", "id": id, "value": value.merging(changes) { $1 }]
    }
    private var sourceManager: [String: Any] {
        ["kind": "manager", "id": "item", "value": ["title": "Parent", "recap": "Full parent recap.\n" + String(repeating: "Body continues. ", count: 20), "recap_preview": "Parent recap",
                                                    "created_at": 1, "updated_at": 11, "project_id": "project", "settled": false, "conversation_id": NSNull(), "recap_reference": NSNull()]]
    }
    private var sourceAddress: [String: Any] { address("address", owner: ("ticket", "source-ticket"), conversation: "conversation", current: true, parent: ("manager", "item")) }
}
