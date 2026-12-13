import XCTest
import Vision

/// Reuses the conversation stub and UI host: native lazy layout, keyboard insets,
/// and animation landing cannot be proved by the host-only scroll policy tests.
final class ConversationLatestTests: XCTestCase {
    @MainActor func testLatestAgainstStreamingStub() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let baseline = ProcessInfo.processInfo.environment["PANELS_LATEST_BASELINE"] == "1"
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base]
        app.launch()
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 8))
        line.tap()
        let composer = app.descendants(matching: .any).matching(identifier: "conversation-composer-region").firstMatch
        app.buttons["conversation-actions"].tap()
        app.buttons["Full"].tap()
        try await Task.sleep(for: .seconds(2))
        let thread = app.scrollViews.firstMatch
        let latest = app.buttons["Latest"]
        try await proof(base, "start/latest-distance")
        // Touch-down should not offer a jump when the newest message is in sight.
        thread.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.7)).press(forDuration: 0.8)
        let start = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.4))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 24)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let appeared = latest.waitForExistence(timeout: 1)
        if !baseline { XCTAssertFalse(appeared, "A tiny scroll should not show Latest") }
        thread.swipeDown(velocity: .slow)
        XCTAssertTrue(latest.waitForExistence(timeout: 3))
        XCTAssertLessThan(latest.frame.maxY, composer.frame.minY, "Latest overlaps the composer")
        latest.tap()
        let landed = latest.waitForNonExistence(timeout: 2)
        if !baseline { XCTAssertTrue(landed, "Latest did not land") }
        try await proof(base, "stop")

        try await proof(base, "start/latest-stream")
        thread.swipeDown(velocity: .slow)
        XCTAssertTrue(latest.waitForExistence(timeout: 3))
        let anchor = try XCTUnwrap(app.readableTexts.matching(NSPredicate(format: "label BEGINSWITH 'Review ' OR value BEGINSWITH 'Review '")).allElementsBoundByIndex.first(where: { $0.isHittable }))
        let before = anchor.frame.minY
        try await proof(base, "stream")
        // Hold through several streamed chunks: a later chunk must not move the reader either.
        try await Task.sleep(for: .seconds(3))
        XCTAssertEqual(anchor.frame.minY, before, accuracy: 3, "Streaming moved the reader")
        if !baseline { XCTAssertEqual(latest.value as? String, "New output") }
        latest.tap()
        let returned = latest.waitForNonExistence(timeout: 3)
        if !baseline { XCTAssertTrue(returned, "Streaming lost the return to Latest") }
        try await proof(base, "finish")
        if !baseline {
            await waitForLastLine(app, above: composer)
            XCTAssertFalse(latest.exists, "Completion lost bottom following")
            try assertLastLineVisible(app, above: composer)
        }
        try await proof(base, "stop")

        try await proof(base, "start/latest-keyboard")
        thread.swipeDown(velocity: .slow)
        let input = app.descendants(matching: .any).matching(identifier: "conversation-input").firstMatch
        input.tap(); input.typeText("Keep my draft")
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        XCTAssertTrue(latest.waitForExistence(timeout: 3))
        XCTAssertLessThan(latest.frame.maxY, composer.frame.minY)
        latest.tap()
        let landedWithKeyboard = latest.waitForNonExistence(timeout: 2)
        if !baseline { await waitForLastLine(app, above: composer) }
        XCTAssertTrue(app.keyboards.firstMatch.exists, "Latest dismissed the keyboard")
        XCTAssertEqual(input.value as? String, "Keep my draft")
        if !baseline { XCTAssertTrue(landedWithKeyboard, "Latest failed with the keyboard open") }
        if !baseline { try assertLastLineVisible(app, above: composer) }
        let capture = XCTAttachment(screenshot: app.screenshot())
        capture.name = "latest-keyboard-landing"; capture.lifetime = .keepAlways; add(capture)
        try await proof(base, "stop")
    }

    @MainActor private func assertLastLineVisible(_ app: XCUIApplication, above composer: XCUIElement) throws {
        let bottom = try XCTUnwrap(lastLineBottom(app), "The final line is not visible")
        XCTAssertLessThan(bottom, composer.frame.minY, "Latest text is below the viewport")
        XCTAssertGreaterThan(bottom, composer.frame.minY - 60, "Latest landed with excess empty space")
    }

    /// Waits until the final line rests in the place `assertLastLineVisible` checks.
    @MainActor private func waitForLastLine(_ app: XCUIApplication, above composer: XCUIElement) async {
        let settled = NSPredicate { _, _ in
            MainActor.assumeIsolated {
                guard let bottom = try? self.lastLineBottom(app) else { return false }
                return bottom < composer.frame.minY && bottom > composer.frame.minY - 60
            }
        }
        await fulfillment(of: [expectation(for: settled, evaluatedWith: nil)], timeout: 2)
    }

    /// The bottom edge of the visible final streamed line, or nil when it is not on screen.
    @MainActor private func lastLineBottom(_ app: XCUIApplication) throws -> CGFloat? {
        // SwiftUI's single multiline accessibility frame can extend beyond its
        // rendered text. Measure the visible final glyphs in the screenshot.
        let capture = app.screenshot()
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        try VNImageRequestHandler(cgImage: XCTUnwrap(capture.image.cgImage)).perform([request])
        guard let last = request.results?.first(where: {
            $0.topCandidates(1).first?.string.contains("End of streamed reply.") == true
        }) else { return nil }
        return app.frame.height * (1 - last.boundingBox.minY)
    }

    @MainActor private func proof(_ base: String, _ operation: String) async throws {
        let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + operation)!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }
}
