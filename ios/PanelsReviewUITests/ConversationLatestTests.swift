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
        // A step opened at the very bottom grows below it. Following must not push it up.
        try await proof(base, "expanding")
        let step = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Checked the newest step'")).firstMatch
        XCTAssertTrue(step.waitForExistence(timeout: 5))
        try await Task.sleep(for: .seconds(1))
        let place = step.frame.minY
        try await proof(base, "start/open-at-latest")
        step.tap()
        let output = app.readableTexts.matching(NSPredicate(format: "label CONTAINS 'output line 1' OR value CONTAINS 'output line 1'")).firstMatch
        XCTAssertTrue(output.waitForExistence(timeout: 3), "The step did not open")
        try await Task.sleep(for: .seconds(1)) // The opening animation lands.
        if !baseline { XCTAssertEqual(step.frame.minY, place, accuracy: 2, "The opened step moved") }
        try await proof(base, "stop")
        step.tap()
        try await proof(base, "reset")
        XCTAssertTrue(step.waitForNonExistence(timeout: 5))
        try await Task.sleep(for: .seconds(1))

        // A link leaves the thread. Back must find the newest line, and a reader scrolled
        // back must keep their place. The Full lens grows the thread above the newest line.
        try await proof(base, "start/link-back")
        try await proof(base, "link")
        let proposal = app.descendants(matching: .any).matching(identifier: "conversation-proposal").firstMatch
        XCTAssertTrue(proposal.waitForExistence(timeout: 5))
        app.buttons["conversation-actions"].tap()
        app.buttons["Focus"].tap()
        try await Task.sleep(for: .seconds(1))
        proposal.tap()
        XCTAssertTrue(app.buttons["conversation-line"].waitForExistence(timeout: 8), "The proposal did not open its Ticket")
        app.backButton.tap()
        XCTAssertTrue(proposal.waitForExistence(timeout: 5))
        app.buttons["conversation-actions"].tap()
        app.buttons["Full"].tap()
        XCTAssertTrue(app.readableTexts.matching(NSPredicate(format: "label CONTAINS 'Full detail 1' OR value CONTAINS 'Full detail 1'")).firstMatch.waitForExistence(timeout: 5))
        try await Task.sleep(for: .seconds(1))
        if !baseline {
            try await assertLastLineVisible(app, above: composer, phase: "link-back", text: "Link check closing line.")
            XCTAssertFalse(latest.exists, "Back from a link left the newest line")
        }
        try await proof(base, "stream")
        try await proof(base, "finish")
        if !baseline {
            try await assertLastLineVisible(app, above: composer, phase: "link-output")
            XCTAssertFalse(latest.exists, "Output after Back from a link did not follow")
        }
        for _ in 0..<6 where !(proposal.exists && proposal.isHittable) { thread.swipeDown(velocity: .slow) }
        XCTAssertTrue(proposal.isHittable, "The proposal is not in sight after scrolling back")
        XCTAssertTrue(latest.waitForExistence(timeout: 3))
        let reading = proposal.frame.minY
        proposal.tap()
        XCTAssertTrue(app.buttons["conversation-line"].waitForExistence(timeout: 8))
        app.backButton.tap()
        XCTAssertTrue(proposal.waitForExistence(timeout: 5))
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(proposal.frame.minY, reading, accuracy: 2, "Back moved a reader who was scrolled back")
        XCTAssertTrue(latest.exists, "Back lost Latest for a reader who was scrolled back")
        latest.tap()
        XCTAssertTrue(latest.waitForNonExistence(timeout: 3))
        try await proof(base, "reset")
        try await Task.sleep(for: .seconds(1))
        try await proof(base, "stop")
        try await proof(base, "start/latest-distance")
        // Touch-down should not offer a jump when the newest message is in sight.
        thread.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.7)).press(forDuration: 0.8)
        let start = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.4))
        // XCTest's .slow can coast past the 120-point threshold even on this short path.
        start.press(
            forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 24)),
            withVelocity: XCUIGestureVelocity(rawValue: 40), thenHoldForDuration: 0.2
        )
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
            try await assertLastLineVisible(app, above: composer, phase: "completion")
            XCTAssertFalse(latest.exists, "Completion lost bottom following")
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
        if !baseline { try await assertLastLineVisible(app, above: composer, phase: "keyboard") }
        XCTAssertTrue(app.keyboards.firstMatch.exists, "Latest dismissed the keyboard")
        XCTAssertEqual(input.value as? String, "Keep my draft")
        if !baseline { XCTAssertTrue(landedWithKeyboard, "Latest failed with the keyboard open") }
        let capture = XCTAttachment(screenshot: app.screenshot())
        capture.name = "latest-keyboard-landing"; capture.lifetime = .keepAlways; add(capture)
        try await proof(base, "stop")
    }

    /// Keep the last complete sample inside the deadline. Vision can take longer
    /// than the entire wait, so it must only see the saved image and geometry.
    @MainActor private func assertLastLineVisible(
        _ app: XCUIApplication, above composer: XCUIElement, phase: String,
        text: String = "End of streamed reply."
    ) async throws {
        let start = ContinuousClock.now
        let deadline = start + .seconds(2)
        var lastFrame: (capture: XCUIScreenshot, height: CGFloat, composerTop: CGFloat, elapsed: Duration)?
        while ContinuousClock.now < deadline {
            let height = app.frame.height
            let composerTop = composer.frame.minY
            let capture = app.screenshot()
            let captured = ContinuousClock.now
            guard captured <= deadline else { break }
            lastFrame = (capture, height, composerTop, start.duration(to: captured))
            try await Task.sleep(for: .milliseconds(150))
        }
        let frame = try XCTUnwrap(lastFrame, "No \(phase) frame captured within two seconds")
        let attachment = XCTAttachment(screenshot: frame.capture)
        attachment.name = "latest-\(phase)-recognition"
        attachment.lifetime = .keepAlways
        add(attachment)

        // SwiftUI's multiline accessibility frame can extend beyond the visible glyphs.
        let recognitionStart = ContinuousClock.now
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        try VNImageRequestHandler(cgImage: XCTUnwrap(frame.capture.image.cgImage)).perform([request])
        let recognition = recognitionStart.duration(to: .now)
        print("Latest \(phase): frame at \(frame.elapsed), recognition \(recognition)")
        let last = try XCTUnwrap(request.results?.first(where: {
            $0.topCandidates(1).first?.string.contains(text) == true
        }), "The final line is not visible")
        let bottom = frame.height * (1 - last.boundingBox.minY)
        print("Latest \(phase): gap \(frame.composerTop - bottom) points")
        XCTAssertLessThan(bottom, frame.composerTop, "Latest text is below the viewport")
        XCTAssertGreaterThan(bottom, frame.composerTop - 60, "Latest landed with excess empty space")
    }

    @MainActor private func proof(_ base: String, _ operation: String) async throws {
        let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + operation)!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }
}
