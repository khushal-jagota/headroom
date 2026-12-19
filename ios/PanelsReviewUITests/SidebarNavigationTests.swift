import XCTest

/// One-off walk of the shell on the Workspace fixture: the Sidebar's cards, destination
/// switches, the system Back swipe over a root page, an edge-only Sidebar swipe, one
/// composer under an open conversation, and a Chief draft kept across destinations.
/// Real navigation, gestures and keyboard layout need the app; model tests cannot prove them.
final class SidebarNavigationTests: XCTestCase {
    /// A notification leaves Review's artifact path retained behind Chief. This one-off
    /// walk proves that the real Sidebar selection discards it, which a queue test cannot.
    /// It reuses the split fixture and host; no production notification service is involved.
    @MainActor func testReviewSelectionClearsRetainedArtifactPath() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        _ = try await URLSession.shared.data(from: URL(string: base + "/proof/review-owner/ticket-split")!)
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        app.openDestination("sidebar-settings")
        app.segmentedControls.buttons["Notifications"].tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = app.buttons["allow-notifications"]
        if allow.waitForExistence(timeout: 5) {
            allow.tap()
            let permission = springboard.buttons["Allow"]
            if permission.waitForExistence(timeout: 5) { permission.tap() }
        }
        app.openDestination("sidebar-review")
        app.openReviewCards()
        let skip = app.buttons["review.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 8))
        skip.tap()
        let message = app.readableText("First unread message")
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        let artifact = app.links.matching(NSPredicate(format: "label CONTAINS %@", "proof.html")).firstMatch
        XCTAssertTrue(artifact.waitForExistence(timeout: 5))
        artifact.tap()
        XCTAssertTrue(app.buttons["Artifact actions"].waitForExistence(timeout: 8))
        capture(app, "review-retained-artifact-before-selection")

        @MainActor func openPush(_ name: String) async throws {
            let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + name)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            let banner = springboard.descendants(matching: .any).matching(identifier: "NotificationShortLookView").firstMatch
            XCTAssertTrue(banner.waitForExistence(timeout: 10))
            banner.tap()
        }
        try await openPush("review-open-chief")
        XCTAssertTrue(app.descendants(matching: .any)["chief-screen"].waitForExistence(timeout: 8))
        app.openDestination("sidebar-review")
        let summary = app.readableText("review.summary.headline")
        XCTAssertTrue(summary.waitForExistence(timeout: 8))
        XCTAssertEqual(summary.readableContent, "3 to review.")
        XCTAssertEqual(app.readableText("review.summary.detail").readableContent, "2 new, 1 skipped.")
        XCTAssertFalse(app.buttons["Artifact actions"].exists)
        capture(app, "review-retained-artifact-cleared")

        // Bare Review notifications keep their summary destination after the visit hook
        // disappears. Chief can retain an open card behind it before the notification.
        app.openReviewCards()
        XCTAssertTrue(skip.waitForExistence(timeout: 8))
        app.openDestination("sidebar-chief")
        try await openPush("review-open-summary")
        XCTAssertTrue(summary.waitForExistence(timeout: 8))
        XCTAssertFalse(skip.exists)
        capture(app, "review-notification-summary")
    }

    @MainActor func testDestinationsBackSwipeAndOneComposer() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/workspace-fixture")!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 12), "Review is the root at launch")
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        capture(app, "sidebar-01-review-root")

        // Cards: Chief first, active Managers with just their names, Settled collapsed, no ticket rows.
        app.openSidebar()
        let wren = app.buttons["sidebar-manager-wren"]
        let science = app.buttons["sidebar-manager-science"]
        XCTAssertTrue(app.buttons["sidebar-chief"].waitForExistence(timeout: 8))
        XCTAssertTrue(wren.waitForExistence(timeout: 8)); XCTAssertTrue(science.exists)
        XCTAssertEqual(wren.label, "Wren release")
        XCTAssertEqual(science.label, "Science site")
        XCTAssertLessThan(app.buttons["sidebar-chief"].frame.minY, wren.frame.minY, "Chief comes first")
        XCTAssertFalse(app.readableText("Choose the release notes").exists, "Cards carry no ticket rows")
        XCTAssertTrue(app.buttons["sidebar-settings"].exists)
        let reopen = app.buttons["Reopen Previous release"]
        XCTAssertFalse(reopen.exists, "Settled starts collapsed")
        capture(app, "sidebar-02-open")

        // The hold and the horizontal pan both start on a button. Neither release opens its page.
        wren.press(forDuration: 0.8)
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Copy")).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 3))
        copy.tap()
        XCTAssertTrue(wren.isHittable)
        let start = science.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
        start.press(forDuration: 0.07, thenDragTo: science.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)))
        XCTAssertTrue(science.waitForNonExistence(timeout: 5))
        app.openSidebar()
        XCTAssertTrue(app.buttons["sidebar-review"].isSelected, "The drag opened a Manager")

        app.buttons["sidebar-settled"].tap()
        XCTAssertTrue(reopen.waitForExistence(timeout: 8))
        capture(app, "sidebar-03-settled-open")
        app.buttons["sidebar-settled"].tap()
        XCTAssertTrue(reopen.waitForNonExistence(timeout: 5))
        // The same icon opens and closes its card, and its value says which.
        let usage = app.buttons["sidebar-usage"], refresh = app.buttons["sidebar-usage-refresh"]
        usage.tap()
        XCTAssertTrue(refresh.waitForExistence(timeout: 5))
        XCTAssertEqual(usage.value as? String, "Expanded")
        usage.tap()
        XCTAssertTrue(refresh.waitForNonExistence(timeout: 5), "The Usage icon did not close its card")
        XCTAssertEqual(usage.value as? String, "Collapsed")

        // Chief: a docked draft, the composer above the keyboard, then the full conversation.
        app.buttons["sidebar-chief"].tap()
        let chiefScreen = app.descendants(matching: .any)["chief-screen"]
        XCTAssertTrue(chiefScreen.waitForExistence(timeout: 8))
        let inputs = app.textFields.matching(identifier: "conversation-input")
        let input = inputs.firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap(); input.typeText("Kept across destinations")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        XCTAssertLessThanOrEqual(input.frame.maxY, keyboard.frame.minY + 1, "The docked composer stays above the keyboard")
        capture(app, "sidebar-04-chief-composer-keyboard")
        app.buttons["conversation-line"].tap()
        XCTAssertTrue(app.buttons["conversation-actions"].waitForExistence(timeout: 8))
        XCTAssertTrue(keyboard.exists, "The keyboard stays up across the push")
        XCTAssertLessThanOrEqual(input.frame.maxY, keyboard.frame.minY + 1, "The page's composer stays above the keyboard")
        XCTAssertEqual(inputs.count, 1, "An open conversation has one composer, with none under it")
        XCTAssertEqual(input.value as? String, "Kept across destinations")
        XCTAssertFalse(app.sidebarButton.exists, "A pushed page shows Back, not the Sidebar button")
        XCTAssertTrue(app.backButton.exists)
        capture(app, "sidebar-05-full-conversation")

        // The system edge swipe goes back from a page pushed on a root.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.buttons["conversation-actions"].waitForNonExistence(timeout: 5), "The Back swipe did not finish")
        XCTAssertTrue(chiefScreen.waitForExistence(timeout: 5))
        XCTAssertEqual(inputs.count, 1)
        XCTAssertEqual(input.value as? String, "Kept across destinations")
        XCTAssertTrue(keyboard.exists, "Back hands the keyboard to the docked composer")

        // Only the leading edge opens the Sidebar; a drag across the page does not.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.45))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.45)))
        XCTAssertFalse(app.buttons["sidebar-review"].waitForExistence(timeout: 2), "A mid-page drag opened the Sidebar")
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(app.buttons["sidebar-review"].waitForExistence(timeout: 5), "The edge swipe did not open the Sidebar")
        capture(app, "sidebar-06-edge-open")

        // A Manager destination shows its page with its headline checklist.
        wren.tap()
        XCTAssertTrue(app.descendants(matching: .any)["orchestrator-screen"].waitForExistence(timeout: 8))
        let checklist = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Before release")).firstMatch
        XCTAssertTrue(checklist.waitForExistence(timeout: 8))
        XCTAssertEqual(checklist.value as? String, "Collapsed")
        checklist.tap()
        XCTAssertTrue(app.buttons["page-check-first"].waitForExistence(timeout: 8))
        capture(app, "sidebar-07-manager")

        // Settings holds the old More places; a pushed place keeps native Back.
        app.openDestination("sidebar-settings")
        for place in ["Usage", "Diagnostics"] {
            XCTAssertTrue(app.buttons[place].waitForExistence(timeout: 8), "Settings has no \(place)")
        }
        XCTAssertFalse(app.buttons["Feedback"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["settings.deployment"].exists)
        capture(app, "sidebar-08-settings")
        app.buttons["Usage"].tap()
        XCTAssertTrue(app.backButton.waitForExistence(timeout: 8))
        app.backButton.tap()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 5))

        // The Chief draft survives the trip through other destinations.
        app.openDestination("sidebar-chief")
        XCTAssertTrue(chiefScreen.waitForExistence(timeout: 8))
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        XCTAssertEqual(input.value as? String, "Kept across destinations")
        app.openDestination("sidebar-review")
        XCTAssertFalse(chiefScreen.exists)
        capture(app, "sidebar-09-back-on-review")
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
