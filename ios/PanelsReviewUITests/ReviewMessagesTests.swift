import XCTest
import UIKit

/// Reuses the offline harness: real SwiftUI, persisted outbox and loopback HTTP only.
final class ReviewMessagesTests: XCTestCase {
    /// The SwiftUI button and card exit must react while the app's unread request
    /// is still held on the wire. The host test covers the sequence race.
    @MainActor func testFirstTapReplyWhileUnreadRefreshWaits() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        func proof(_ name: String) async throws -> Data {
            let (data, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + name)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return data
        }
        func refreshIsHeld() async throws -> Bool {
            let data = try await proof("review-read-status")
            return try JSONDecoder().decode([String: Bool].self, from: data)["held"] == true
        }

        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        app.openReviewCards()
        let message = app.readableText("First unread message")
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        let open = app.buttons["review.openConversation"]
        XCTAssertTrue(open.exists)
        open.tap()
        XCTAssertTrue(app.segmentedControls["conversation-lens"].waitForExistence(timeout: 10))
        _ = try await proof("arm-review-read")
        app.backButton.tap()
        let deadline = ContinuousClock.now + .seconds(8)
        while try await !refreshIsHeld(), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(100))
        }
        let heldBeforeSend = try await refreshIsHeld()
        XCTAssertTrue(heldBeforeSend)
        XCTAssertTrue(message.exists, "The displayed run remains available during refresh")

        let input = app.textFields["conversation-input"].firstMatch
        input.tap()
        input.typeText("Sent on the first tap")
        app.buttons["Send message"].tap()
        XCTAssertTrue(message.waitForNonExistence(timeout: 5))
        let heldAfterSend = try await refreshIsHeld()
        XCTAssertTrue(heldAfterSend, "The card leaves before the unread response")

        let data = try await proof("writes")
        let writes = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        let replies = writes.filter { $0["owner_read_through_sequence"] != nil }
        XCTAssertEqual(replies.count, 1)
        XCTAssertEqual(replies.first?["owner_read_through_sequence"] as? Int, 3)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Review after one Send tap while refresh is held"
        shot.lifetime = .keepAlways
        add(shot)
        _ = try await proof("release-review-read")
    }

    // This one-off walkthrough needs explicit live-read authorization before use.
}
