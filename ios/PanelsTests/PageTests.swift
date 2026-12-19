import XCTest
#if os(iOS)
import SwiftUI
import UIKit
#endif
@testable import Panels

@MainActor final class PageTests: XCTestCase {
    private func json(_ text: String) throws -> PageJSON { try JSONDecoder().decode(PageJSON.self, from: Data(text.utf8)) }
    private func page() throws -> PageJSON { try json(Self.pageWire) }
    static let pageWire = #"{"kind":"headroom.page","version":1,"title":"Release","summary":"","blocks":[{"type":"section","id":"section","title":"Steps","views":[{"id":"a","label":"Plan","blocks":[{"type":"checklist","id":"chosen","items":[{"id":"one","label":"First","state":"open"}]}]}]}],"headline":{"block_id":"chosen","deadline":"2026-11-04"}}"#

    /// One corpus proof covers the cross-language presentation boundary using the
    /// current web's functions, not copied expectations or another browser host.
    func testCurrentWebCatalogueAndCurveParity() throws {
        guard let path = ProcessInfo.processInfo.environment["PANELS_PAGE_PARITY_PATH"] else { throw XCTSkip("Run ios/scripts/test-offline.sh for the web oracle") }
        let corpus = try JSONDecoder().decode(PageJSON.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        XCTAssertEqual(corpus["cases"].array.count, 132)
        for item in corpus["cases"].array {
            let block = item["block"], range = item["range"].text, name = item["name"].text
            let data = PageChartPresentation.data(block, values: [], range: range)
            let headline = PageChartPresentation.headline(block, data: data, active: item["active"].string, range: range)
            XCTAssertEqual(data.count, item["data"].array.count, name)
            for (actual, expected) in zip(data, item["data"].array) {
                XCTAssertEqual(actual.id, expected["key"].text, name)
                XCTAssertEqual(actual.values, expected["values"].objectNumbers, name)
            }
            XCTAssertEqual(headline.value, item["headline"]["value"].number, name)
            XCTAssertEqual(headline.target, item["headline"]["target"].number, name)
            XCTAssertEqual(PageChartPresentation.tone(block, headline: headline), item["tone"].text, name)
            XCTAssertEqual(PageChartPresentation.comparison(block, headline: headline), item["comparison"].text, name)
        }
        for item in corpus["curves"].array {
            let actual = PageLineGeometry.samples(values: item["values"].array.map(\.number), positions: item["positions"].array.compactMap(\.number), breaks: item["breaks"].array.map { $0.bool == true }, smooth: item["smooth"].bool == true)
            for (point, expected) in zip(actual, item["samples"].array) {
                if let number = expected.number { XCTAssertEqual(try XCTUnwrap(point), number, accuracy: 0.00001) }
                else { XCTAssertNil(point) }
            }
        }
    }
    func testManualReadingKeepsItsFractionDigitsAndGrouping() throws {
        let block = try json(#"{"format":{"prefix":"Q4 ","suffix":" hours2"}}"#)
        XCTAssertEqual(PageChartPresentation.format(PageChartPresentation.manualDisplayBlock(block, value: 1000.25), 1000.25), "Q4 1,000.25 hours2")
    }
    func testServerCalendarAndRecursiveChecklistProjectionKeepTheSavedDocument() throws {
        let original = try page()
        let headline = try XCTUnwrap(PageHeadline(original))
        XCTAssertEqual(headline.blockId, "chosen")
        XCTAssertEqual(headline.deadline, "2026-11-04")
        XCTAssertNil(PageHeadline(original.setting("headline", .null)))
        let today = "2026-11-04"
        XCTAssertEqual(PagePresentation.deadlineTone(headline.deadline, completed: false, today: today), "attention")
        XCTAssertEqual(PagePresentation.deadlineTone("2026-11-03", completed: false, today: today), "bad")
        XCTAssertEqual(PagePresentation.deadlineTone(nil, completed: true, today: today), "neutral")
        XCTAssertEqual(PagePresentation.deadlineTone(headline.deadline, completed: true, today: today), "good")
        XCTAssertEqual(PagePresentation.checklists(original["blocks"].array).map(\.id), ["chosen"])
        let changed = PagePresentation.updateBlock(original["blocks"].array, id: "chosen") { $0.setting("title", .string("Changed")) }
        XCTAssertEqual(changed.first?["title"].text, "Steps")
        XCTAssertEqual(changed.first?["views"].array.first?["label"].text, "Plan")
        XCTAssertEqual(PagePresentation.checklists(changed).first?["title"].text, "Changed")
        let order = try json(#"{"items":[{"id":"a","state":"open"},{"id":"b","state":"done"},{"id":"c","state":"blocked"}]}"#)
        XCTAssertEqual(PagePresentation.nextChecklistItem(order, after: "b"), "c")
        XCTAssertEqual(PagePresentation.nextChecklistItem(order, after: "c"), "a")
        let roundTrip = try JSONDecoder().decode(PageJSON.self, from: JSONEncoder().encode(original))
        XCTAssertEqual(roundTrip, original)
    }
    func testLatestMissingReadingAndFutureExpectationNeverBorrowAnotherActual() throws {
        let chart = try json(#"{"type":"chart","id":"line","kind":"line","placement":"primary","measure_id":"m","target":10}"#)
        let observations = try json(#"[{"measure_id":"m","date":"2026-11-01","value":12},{"measure_id":"m","date":"2026-11-02","value":null}]"#).array
        let data = PageChartPresentation.data(chart, values: observations, range: "month")
        XCTAssertNil(PageChartPresentation.headline(chart, data: data).value)
        XCTAssertEqual(PageChartPresentation.headline(chart, data: data, active: "2026-11-01").value, 12)
        let expectation = chart.setting("expectation", .object(["op": .string("constant"), "value": .number(10)]))
        let projection = try json(#"{"kind":"scalar","today":"2026-11-02","summary_date":"2026-11-02","points":[{"date":"2026-11-02","actual":{"status":"value","value":6},"expected":{"status":"value","value":10},"difference":-4,"meets_expectation":false,"break_before":false},{"date":"2026-11-03","actual":{"status":"missing_input","value":null},"expected":{"status":"value","value":11},"difference":null,"meets_expectation":null,"break_before":true}]}"#)
        let all = PageChartPresentation.data(expectation, values: [], range: "all", projection: projection)
        XCTAssertEqual(all.count, 2)
        XCTAssertTrue(all[1].breakBefore)
        XCTAssertNil(all[1].values["actual"])
        XCTAssertEqual(PageChartPresentation.headline(expectation, data: all, projection: projection).value, 6)
        XCTAssertEqual(PageChartPresentation.data(expectation, values: [], range: "week", projection: projection).count, 1)
        XCTAssertEqual(PageChartPresentation.tone(expectation, headline: .init(value: 20, target: 10)), "neutral")
    }
    /// A chart split by project takes the shared series colours by order, as web does: grouped bars by
    /// their place, series by theirs. Nothing reads a project colour, which the server no longer sends.
    func testChartsSplitByProjectTakeSeriesColoursInOrder() throws {
        let block = try json(#"{"type":"chart","id":"p","kind":"bar","placement":"primary","binding":{"kind":"dataset","dataset_id":"d"},"aggregate":"sum"}"#)
        let point = { (key: String) in #"{"key":"\#(key)","label":"\#(key)","date":null,"actual":{"status":"value","value":1}}"# }
        let grouped = try json(#"{"kind":"category","split_by_project":true,"ranges":[{"id":"all","axis":"category","series":[{"key":"actual","label":"Hours","points":[\#(point("legacy")),\#(point("grove")),\#(point("meadow"))]}],"point_summaries":[]}]}"#)
        XCTAssertEqual(PageChartPresentation.data(block, values: [], range: "all", projection: grouped).map(\.seriesSlot), [0, 1, 2])
        XCTAssertEqual(PageChartPresentation.data(block, values: [], range: "all", projection: grouped.setting("split_by_project", .bool(false))).map(\.seriesSlot), [nil, nil, nil])
        let lines = try json(#"{"kind":"category","split_by_project":true,"ranges":[{"id":"all","axis":"date","series":[{"key":"a","label":"Grove","points":[]},{"key":"b","label":"Meadow","points":[]}],"point_summaries":[]}]}"#)
        XCTAssertTrue(PageChartPresentation.selectedSeries(block, range: "all", projection: lines).allSatisfy { $0["color"].isNull })
    }
    func testCategoryHeadlinesUseBackendSummaryAndPartialEvidenceIndependentlyFromColour() throws {
        let block = try json(#"{"type":"chart","id":"a","kind":"bar","placement":"primary","binding":{"kind":"dataset","dataset_id":"d"},"aggregate":"sum","unit":"%","format":{"decimals":1},"difference_unit":"pp"}"#)
        let projection = try json(#"{"kind":"category","ranges":[{"id":"all","label":"All time","axis":"category","series":[{"key":"actual","label":"Activation","points":[{"key":"one","label":"One","date":null,"actual":{"status":"value","value":10}},{"key":"two","label":"Two","date":null,"actual":{"status":"value","value":90}}]}],"summary":{"actual":{"status":"value","value":35,"partial":true,"coverage_status":"partial","missing_dates":["2026-11-01"],"reasons":["Retained history is limited"]},"comparison":{"status":"value","value":40},"difference":-5,"meets_expectation":false,"date":null},"point_summaries":[] }]}"#)
        let data = PageChartPresentation.data(block, values: [], range: "all", projection: projection)
        let headline = PageChartPresentation.headline(block, data: data, projection: projection)
        XCTAssertEqual(headline.value, 35)
        XCTAssertEqual(headline.target, 40)
        XCTAssertEqual(PageChartPresentation.comparison(block, headline: headline), "5.0 pp below target")
        XCTAssertEqual(PageChartPresentation.tone(block, headline: headline), "bad")
        let recentBlock = block.setting("headline", .string("most_recent"))
        let recentProjection = try json(#"{"kind":"category","ranges":[{"id":"all","headline_label":"Most recent week","summary":{"actual":{"status":"value","value":35},"date":"2026-10-19"},"point_summaries":[{"key":"2026-10-26","summary":{"actual":{"status":"value","value":9}}}]}]}"#)
        let datum = PageChartDatum(id: "2026-10-26", label: "Week of Oct 26")
        let recent = PageChartPresentation.headline(recentBlock, data: [datum], projection: recentProjection)
        XCTAssertEqual(recent.figureLabel, "Most recent week · Week of Oct 19")
        let inspected = PageChartPresentation.headline(recentBlock, data: [datum], active: datum.id, projection: recentProjection)
        XCTAssertEqual(inspected.value, 9)
        XCTAssertEqual(inspected.figureLabel, "Week of Oct 26")
    }
    /// Each chart offers what it can draw. A weekly dataset has no Daily, a chart opens on its
    /// smallest unit, and a Monthly bar is named by its month.
    func testChartUnitsOfferEachChartsOwnChoices() throws {
        let stacked = try json(#"{"type":"chart","id":"s","kind":"bar","stacked":true,"placement":"primary","binding":{"kind":"dataset","dataset_id":"d"}}"#)
        let weekly = try json(#"{"kind":"category","range_choices":["weekly","monthly"],"ranges":[{"id":"monthly","label":"Monthly","axis":"date","series":[{"key":"a","label":"A","points":[{"key":"2026-10-01","label":"2026-10-01","date":"2026-10-01","actual":{"status":"value","value":9}}]}],"summary":{"actual":{"status":"value","value":9},"comparison":null,"difference":null,"meets_expectation":null,"date":null},"point_summaries":[]}]}"#)
        XCTAssertEqual(PageChartPresentation.rangeChoices(stacked, projection: weekly).map(\.1), ["Weekly", "Monthly"])
        XCTAssertEqual(PageChartPresentation.chosenRange("month", ["weekly", "monthly"]), "weekly")
        XCTAssertEqual(PageChartPresentation.chosenRange("week", ["week", "month", "all"]), "week")
        XCTAssertEqual(PageChartPresentation.categoryRange(weekly, "weekly")["id"].text, "monthly")
        XCTAssertEqual(PageChartPresentation.data(stacked, values: [], range: "monthly", projection: weekly).map(\.label), ["Oct"])
        let authored = try json(#"{"type":"chart","id":"h","kind":"bar","placement":"primary","series":[{"name":"A","points":[]}]}"#)
        XCTAssertTrue(PageChartPresentation.rangeChoices(authored, projection: .null).isEmpty)
    }
    func testReferenceInterpolationAndCompositionDoNotInventMissingMembers() throws {
        let chart = try json(#"{"type":"chart","id":"x","kind":"allocation","placement":"supporting","series":[{"name":"Build","points":[{"label":"2026-11-01","value":5},{"label":"2026-11-03","value":7}]},{"name":"Read","points":[{"label":"2026-11-01","value":3},{"label":"2026-11-03","value":null}]}],"reference":[{"date":"2026-11-01","value":10},{"date":"2026-11-03","value":20}]}"#)
        XCTAssertEqual(PageChartPresentation.reference(chart, date: "2026-11-02"), 15)
        XCTAssertNil(PageChartPresentation.reference(chart, date: "2026-11-04"))
        let data = PageChartPresentation.data(chart, values: [], range: "all")
        XCTAssertNil(PageChartPresentation.headline(chart, data: data).value)
        XCTAssertEqual(PageChartPresentation.headline(chart, data: data, active: "2026-11-01").value, 8)
        XCTAssertEqual(PageChartPresentation.suffix(try json(#"{"unit":"words"}"#)), " words")
        XCTAssertEqual(PageChartPresentation.suffix(try json(#"{"unit":"words","format":{"suffix":"x"}}"#)), "x")
        let manual = PageChartPresentation.manualDisplayBlock(chart, value: 2.125)
        XCTAssertEqual(PageChartPresentation.format(manual, 2.125), "2.125")
        XCTAssertEqual(PageChartPresentation.format(PageChartPresentation.manualDisplayBlock(chart, value: 400), 400), "400")
        XCTAssertEqual(PageChartPresentation.manualLiteral(chart, value: 1e-25), "1e-25")
    }
    /// Replaceable child views ask their parent route for the same edit owner.
    /// Holder acquisition and server isolation survive child recreation.
    func testRouteOwnerReusesHolderEditsAcrossChildRecreation() async throws {
        PageProtocol.state.reset(try page())
        let api = client(), resources = ResourceOwner(api: client()), route = PageSessionRoute()
        var child: PageSession? = route.holder(.manager("holder-test"), api: api, resources: resources)
        weak var retained = child
        let block = try json(#"{"measure_id":"m","manual":{"model":"daily_quota"}}"#)
        let editor = try XCTUnwrap(child).manual(block)
        editor.accept(try APIClient.decoder().decode(PageManualState.self, from: Data(PageProtocolState.manualState.utf8)))
        await editor.write(delta: 7)
        await child?.updateBlock("chosen", revision: 3, update: Self.tickFirst)
        XCTAssertTrue(child?.hasPendingEdit == true, "The holder page is at revision 4, so this save is refused")
        child = nil // The old page view and its local state disappear.
        let replacement = route.holder(.manager("holder-test"), api: api, resources: resources)
        XCTAssertTrue(replacement === retained)
        XCTAssertTrue(replacement.hasPendingEdit)
        XCTAssertTrue(replacement.manual(block) === editor)
        XCTAssertNotNil(editor.pending)
        let chief = route.holder(.chief, api: api, resources: resources)
        XCTAssertFalse(chief === replacement)
        let otherAPI = APIClient(baseURL: URL(string: "https://other.example")!)
        let other = route.holder(.manager("holder-test"), api: otherAPI, resources: ResourceOwner(api: otherAPI))
        XCTAssertFalse(other === replacement)
        XCTAssertTrue(route.holder(.manager("holder-test"), api: api, resources: resources) === replacement)
        XCTAssertEqual(route.retainedCount, 1, "Only the dirty session survives selection changes")
        await replacement.discard(); await editor.discard()
        _ = route.holder(.chief, api: api, resources: resources)
        XCTAssertEqual(route.retainedCount, 1, "Clean inactive sessions do not accumulate")
    }
    /// The checklist tick PageChecklist sends: the first item becomes done.
    nonisolated private static func tickFirst(_ block: PageJSON) -> PageJSON {
        block.setting("items", .array(block["items"].array.map { $0.id == "one" ? $0.setting("state", .string("done")) : $0 }))
    }
    /// Holder readings are unversioned, so a good read leaves the resource flagged stale.
    /// The page must still show them as current, and show the note only for a lag or a failure.
    func testHolderReadingsAreStaleOnlyWhenBehindOrFailed() async throws {
        PageProtocol.state.reset(try page())
        let api = client()
        let session = PageSession.holder(.chief, api: api, resources: ResourceOwner(api: api))
        await session.refresh()
        XCTAssertEqual(session.readings?.revision, 4)
        XCTAssertFalse(session.readingsAreStale)
        PageProtocol.state.setReadings(revision: 3)
        await session.refresh()
        XCTAssertEqual(session.readings?.revision, 3)
        XCTAssertTrue(session.readingsAreStale, "The page revision is ahead of the readings")
        PageProtocol.state.setReadings(revision: 9, fails: true)
        await session.refresh()
        XCTAssertTrue(session.readingsAreStale, "The last read failed")
        PageProtocol.state.setReadings(revision: 9)
        await session.refresh()
        XCTAssertFalse(session.readingsAreStale)
    }
    /// A fixed 8 pt gap left 90 bars in a phone-width plot with no width at all.
    func testManyBarsKeepAWidthAndWeekKeepsItsGaps() {
        let width = 284.0
        for count in [7, 30, 90] {
            let gaps = PageChartPresentation.barGaps(width: width, count: count)
            let bar = (width - gaps.bars * Double(count - 1)) / Double(count)
            XCTAssertGreaterThan(bar, 1, "\(count) bars")
        }
        let week = PageChartPresentation.barGaps(width: width, count: 7)
        XCTAssertEqual(week.bars, 8)
        XCTAssertEqual(week.series, 2)
    }
    /// A held column's popup lists only shown parts with a reading other than 0, in order.
    func testHeldColumnPopupLeavesOutZeroMissingAndHiddenParts() {
        let keys = ["atlas", "beacon", "cobalt", "dune", "target"]
        let values = ["atlas": 3.0, "beacon": 0, "dune": -2, "target": 5]
        XCTAssertEqual(PageChartPresentation.inspectionKeys(keys, values: values, hidden: []), ["atlas", "dune", "target"])
        XCTAssertEqual(PageChartPresentation.inspectionKeys(keys, values: values, hidden: ["dune"]), ["atlas", "target"])
    }
    func testUncertainManualWriteRetriesExactIdentityAndDoesNotRegressState() async throws {
        PageProtocol.state.reset(try page())
        let editor = PageManualEditor(measureID: "m", cumulative: true, api: client())
        await editor.refresh()
        await editor.write(delta: 7)
        XCTAssertNotNil(editor.error)
        XCTAssertNotNil(editor.pending)
        await editor.retry()
        XCTAssertNil(editor.error)
        XCTAssertEqual(editor.state?.value(cumulative: true), 12)
        let writes = PageProtocol.state.manualWrites()
        XCTAssertEqual(writes.count, 2)
        XCTAssertEqual(writes[0], writes[1])
        XCTAssertEqual(writes[0]["date"].text, "2026-11-04")
        let old = try APIClient.decoder().decode(PageManualState.self, from: Data(PageProtocolState.manualState.utf8))
        editor.accept(old)
        XCTAssertEqual(editor.state?.writeRevision, 2)
    }
    func testHeadlinesDecodeOneTagPerHolder() throws {
        let wire = #"{"headlines":[{"holder_kind":"chief","holder_id":null,"block":{"type":"checklist","id":"chosen","items":[]},"deadline":"2026-11-04","status":"attention","completed":false,"page_revision":4},{"holder_kind":"manager","holder_id":"m","block":{"type":"chart","id":"words","kind":"line","placement":"primary"},"deadline":null,"status":"neutral","completed":false,"page_revision":2}],"status_date":"2026-11-04","next_refresh_at":1793836800}"#
        let response = try APIClient.decoder().decode(HeadlinesResponse.self, from: Data(wire.utf8))
        XCTAssertEqual(response.statusDate, "2026-11-04")
        XCTAssertEqual(response.headlines.map(\.holder), [PageHolder.chief, .manager("m")])
        XCTAssertEqual(response.headlines[0].block.id, "chosen")
        XCTAssertEqual(response.headlines[0].block["items"], .array([]))
        XCTAssertEqual(response.headlines[1].block["placement"].text, "primary")
        XCTAssertEqual(response.headlines[1].pageRevision, 2)
        XCTAssertEqual(PageHolder.manager("m").conversationOwner, .manager("m"))
        XCTAssertEqual(PageHolder.chief.conversationOwner, .chief)
    }

    func testHolderPageEditsUseHolderRevisionAndPreserveTheDocument() async throws {
        PageProtocol.state.reset(try page())
        let session = PageSession.holder(.manager("holder-test"), api: client())
        await session.refresh()
        XCTAssertTrue(session.hasContent)
        XCTAssertEqual(session.revision, 4)
        XCTAssertEqual(session.readings?.pageId, "holder-test")
        await session.updateBlock("chosen", revision: 3) { $0.setting("title", .string("Changed")) }
        XCTAssertNotNil(session.saveError)
        XCTAssertEqual(session.revision, 4)
        XCTAssertEqual(PageProtocol.state.writes().last?["expected_revision"].number, 3)
        await session.discard()
        await session.updateBlock("chosen", revision: 4) { $0.setting("title", .string("Changed")) }
        XCTAssertNil(session.saveError)
        XCTAssertEqual(session.revision, 5)
        XCTAssertEqual(PagePresentation.checklists(session.page?["blocks"].array ?? []).first?["title"].text, "Changed")
        XCTAssertEqual(session.page?["blocks"].array.first?["title"].text, "Steps")
        XCTAssertEqual(PageProtocol.state.writes().count, 2)
    }

    /// The server test replays this same fixture through the repaired transactions.
    /// Existing stubs alone cannot prove that native request shape reaches that door.
    func testNativeDocumentRequestsMatchRepairedTransactionFixtureAndKeepCapturedRevision() async throws {
#if SWIFT_PACKAGE
        let fixtureURL = try XCTUnwrap(Bundle.module.url(forResource: "document-revision-requests", withExtension: "json", subdirectory: "Fixtures"))
#else
        let fixtureURL = try XCTUnwrap(Bundle(for: PageTests.self).url(forResource: "document-revision-requests", withExtension: "json"))
#endif
        let fixture = try JSONDecoder().decode(PageJSON.self, from: Data(contentsOf: fixtureURL))
        for item in fixture["cases"].array {
            let before = PagePresentation.updateBlock(fixture["page"]["blocks"].array, id: "native-text") { $0.setting("text", .string("Before native edit")) }
            PageProtocol.state.reset(fixture["page"].setting("blocks", .array(before))); PageProtocol.state.delayWrites()
            let api = client()
            let session: PageSession
            switch item["kind"].text {
            case "chief": session = PageSession.holder(.chief, api: api)
            default: session = PageSession.holder(.manager("holder-test"), api: api)
            }
            await session.refresh()
            let captured = try XCTUnwrap(item["expected_revision"].number)
            XCTAssertEqual(session.revision, Int(captured))
            await session.updateBlock("native-text", revision: Int(captured)) { $0.setting("text", .string("Native submitted")) }
            XCTAssertNil(session.saveError)
            XCTAssertEqual(session.revision, Int(captured) + 1)
            // Even a no-op body must reject the captured revision after acceptance.
            await session.updateBlock("native-text", revision: Int(captured)) { $0.setting("text", .string("Native submitted")) }
            XCTAssertNotNil(session.saveError)
            await session.retry()
            let expected = PageJSON.object(["page": fixture["page"], "expected_revision": .number(captured)])
            XCTAssertEqual(PageProtocol.state.writes(), [expected, expected, expected], "A failed retry never rebases the captured edit")
            for bytes in PageProtocol.state.wireWrites() {
                let wire = String(decoding: bytes, as: UTF8.self)
                // The repaired server rejects 5.0. This checks emitted protocol bytes,
                // rather than JSON numeric equality, which conflates 5 and 5.0.
                let integerToken = #""expected_revision"\s*:\s*"# + String(Int(captured)) + #"(?=\s*[,}])"#
                XCTAssertNotNil(wire.range(of: integerToken, options: .regularExpression))
            }
            let path = item["path"].text.replacingOccurrences(of: "{manager_id}", with: "holder-test")
            XCTAssertEqual(PageProtocol.state.patchRequests().map { $0.url?.path }, [path, path, path])
            for request in PageProtocol.state.patchRequests() {
                XCTAssertEqual(request.httpMethod, "PATCH")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Panels-iOS-Build"), NativeBuildGate.build)
            }
        }
    }

    func testHolderConversationUsesTheCurrentConversationAndSendDoor() async throws {
        PageProtocol.state.reset(try page())
        let api = client()
        for holder in [PageHolder.chief, .manager("holder-test")] {
            let current = try await api.currentConversation(holder.conversationOwner)
            XCTAssertEqual(current, holder.kind == .chief ? "chief-current" : "manager-current")
            let message = ConversationSend(conversationId: current, content: [.init(text: "Hello holder")], senderMessageId: UUID().uuidString, sentAtUnixMilliseconds: 1)
            let delivery = try await api.sendConversation(holder.conversationOwner, message: message)
            XCTAssertEqual(delivery.conversationId, current)
            XCTAssertEqual(delivery.fate, "injected")
        }
        XCTAssertEqual(PageProtocol.state.requests(), ["/api/chief/conversation", "/api/chief/conversation/send", "/api/managers/holder-test/workspace", "/api/managers/holder-test/conversation/send"])
    }

    #if os(iOS)
    /// The prior header-only scroller excluded body width and height. One native
    /// host proves row containment without a server or another screen journey.
    func testTableScrollContainsWideRowsAndEveryRowHeight() async throws {
        let row: PageJSON = .array([.string("A long body value that exceeds the short column header"), .string("Another long body value for the second column")])
        func measure(_ rows: [PageJSON]) async throws -> (viewport: CGSize, content: CGSize) {
            let block: PageJSON = .object(["id": .string("table"), "type": .string("table"), "columns": .array([.string("A"), .string("B")]), "rows": .array(rows)])
            let session = PageSession.holder(.chief, api: client())
            let host = UIHostingController(rootView: ScrollView { PageBlocks(blocks: [block], session: session) })
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            host.view.layoutIfNeeded()
            await Task.yield()
            host.view.layoutIfNeeded()
            func scrolls(in view: UIView) -> [UIScrollView] {
                ((view as? UIScrollView).map { [$0] } ?? []) + view.subviews.flatMap { scrolls(in: $0) }
            }
            let views = scrolls(in: host.view)
            let page = try XCTUnwrap(views.first)
            let table = try XCTUnwrap(views.dropFirst().first)
            XCTAssertLessThanOrEqual(page.contentSize.width, page.bounds.width + 1, "The page itself cannot scroll sideways")
            return (table.bounds.size, table.contentSize)
        }
        let single = try await measure([row])
        let multiple = try await measure([row, row, row])
        XCTAssertGreaterThan(single.viewport.width, 0)
        XCTAssertLessThanOrEqual(single.viewport.width, 390, "The table viewport stays within the phone")
        XCTAssertGreaterThan(single.content.width, single.viewport.width, "Body cells determine the horizontal scroll extent")
        XCTAssertGreaterThan(multiple.content.height, single.content.height + 20, "Every body row stays inside the same scroll content")
    }
    #endif

    private func client() -> APIClient {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [PageProtocol.self]
        return APIClient(baseURL: URL(string: "https://pages-tests.example")!, session: URLSession(configuration: config))
    }
}

private final class PageProtocol: URLProtocol, @unchecked Sendable {
    static let state = PageProtocolState()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            let (status, data) = try Self.state.response(request)
            let deliver: @Sendable () -> Void = { [self] in
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self)
            }
            if request.httpMethod == "PATCH", Self.state.delaysAcceptedWrites { DispatchQueue.global().asyncAfter(deadline: .now() + 0.05, execute: deliver) }
            else { deliver() }
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() { }
}
private final class PageProtocolState: @unchecked Sendable {
    let lock = NSLock()
    private var pageWrites: [PageJSON] = []
    private var encodedPageWrites: [Data] = []
    private var commands: [PageJSON] = []
    private var recordedRequests: [URLRequest] = []
    private var holderRevision = 4
    private var document: PageJSON = .null
    private var delaysWrites = false
    private var readingsRevision = 9
    private var readingsFail = false
    func setReadings(revision: Int, fails: Bool = false) { lock.lock(); defer { lock.unlock() }; readingsRevision = revision; readingsFail = fails }
    var delaysAcceptedWrites: Bool { lock.lock(); defer { lock.unlock() }; return delaysWrites }
    func delayWrites() { lock.lock(); defer { lock.unlock() }; delaysWrites = true }
    func requests() -> [String] { lock.lock(); defer { lock.unlock() }; return recordedRequests.compactMap { $0.url?.path } }
    func patchRequests() -> [URLRequest] { lock.lock(); defer { lock.unlock() }; return recordedRequests.filter { $0.httpMethod == "PATCH" } }
    static let manualState = #"{"measure_id":"m","definition_revision":1,"write_revision":1,"timezone":"UTC","current_date":"2026-11-04","date":"2026-11-04","observation":{"value":5},"latest_observation":{"value":5}}"#
    func reset(_ page: PageJSON) { lock.lock(); defer { lock.unlock() }; pageWrites = []; encodedPageWrites = []; commands = []; recordedRequests = []; delaysWrites = false; readingsRevision = 9; readingsFail = false; holderRevision = 4; document = page }
    func writes() -> [PageJSON] { lock.lock(); defer { lock.unlock() }; return pageWrites }
    func wireWrites() -> [Data] { lock.lock(); defer { lock.unlock() }; return encodedPageWrites }
    func manualWrites() -> [PageJSON] { lock.lock(); defer { lock.unlock() }; return commands }
    private func bodyData(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var result = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; result.append(buffer, count: count) }
        return result
    }
    func response(_ request: URLRequest) throws -> (Int, Data) {
        lock.lock(); defer { lock.unlock() }
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let path = request.url!.path
        recordedRequests.append(request)
        // This domain fixture exercises the ordinary endpoints. It does not serve envelopes.
        if path == "/api/resource-body" { return (404, Data(#"{"error":{"message":"Resource endpoint unavailable"}}"#.utf8)) }
        if path == "/api/chief/conversation" { return (200, Data(#"{"conversation_id":"chief-current"}"#.utf8)) }
        if path == "/api/managers/holder-test/workspace" {
#if SWIFT_PACKAGE
            let fixture = Bundle.module.url(forResource: "manager", withExtension: "json", subdirectory: "Fixtures")!
#else
            let fixture = Bundle(for: PageTests.self).url(forResource: "manager", withExtension: "json")!
#endif
            var value = try JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as! [String: Any]
            var manager = value["manager"] as! [String: Any]; manager["conversation_id"] = "manager-current"; value["manager"] = manager
            return (200, try JSONSerialization.data(withJSONObject: value))
        }
        if path == "/api/chief/conversation/send" || path == "/api/managers/holder-test/conversation/send" {
            guard request.httpMethod == "POST", request.value(forHTTPHeaderField: "X-Panels-iOS-Build") == NativeBuildGate.build else { throw URLError(.badServerResponse) }
            let body = try JSONDecoder().decode(PageJSON.self, from: bodyData(request))
            let expected = path == "/api/chief/conversation/send" ? "chief-current" : "manager-current"
            guard body["conversation_id"].text == expected else { throw URLError(.badServerResponse) }
            return (200, Data("{\"conversation_id\":\"\(expected)\",\"fate\":\"injected\"}".utf8))
        }
        if path == "/api/managers/holder-test/page/readings" || path == "/api/chief/page/readings" {
            if readingsFail { throw URLError(.timedOut) }
            return (200, Data("{\"page_id\":\"holder-test\",\"revision\":\(min(holderRevision, readingsRevision)),\"status\":\"neutral\",\"status_date\":\"2026-11-05\",\"next_refresh_at\":1794000000,\"values\":[],\"sources\":[],\"charts\":{}}".utf8))
        }
        if path == "/api/managers/holder-test/page" || path == "/api/chief/page" {
            if request.httpMethod == "PATCH" {
                let data = bodyData(request)
                let body = try JSONDecoder().decode(PageJSON.self, from: data); pageWrites.append(body); encodedPageWrites.append(data)
                if body["expected_revision"].number != Double(holderRevision) { return (409, Data(#"{"error":{"message":"Holder page changed"}}"#.utf8)) }
                document = body["page"]; holderRevision += 1
            }
            return (200, try encoder.encode(HolderPage(page: document, pageRevision: holderRevision)))
        }
        if path.hasSuffix("/manual-state") { return (200, Data(Self.manualState.utf8)) }
        if path.hasSuffix("/manual-writes") {
            let body = try JSONDecoder().decode(PageJSON.self, from: bodyData(request))
            commands.append(body)
            if commands.count == 1 { throw URLError(.timedOut) }
            let reply = #"{"receipt":{"date":"2026-11-04"},"replayed":true,"state":{"measure_id":"m","definition_revision":1,"write_revision":2,"timezone":"UTC","current_date":"2026-11-04","date":"2026-11-04","observation":{"value":12},"latest_observation":{"value":12}}}"#
            return (200, Data(reply.utf8))
        }
        return (404, Data(#"{"error":{"message":"Not found"}}"#.utf8))
    }
}

private extension PageJSON {
    var objectNumbers: [String: Double] {
        guard case .object(let fields) = self else { return [:] }
        return fields.compactMapValues(\.number)
    }
}
