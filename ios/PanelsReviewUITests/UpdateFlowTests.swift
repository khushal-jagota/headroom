import XCTest

/// One-off review of the update UI. All writes and connection loss use the loopback fixture.
final class UpdateFlowTests: XCTestCase {
    @MainActor func testUpdateCardAndTargetedRetry() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_OFFLINE_STUB_URL"])
        let control = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_REACHABILITY_CONTROL_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        XCTAssertEqual(URL(string: control)?.host, "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        defer { app.terminate() }

        func capture(_ name: String) {
            let attachment = XCTAttachment(screenshot: app.screenshot())
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        func openUpdates(captureRow: Bool = false) {
            app.openDestination("sidebar-settings", timeout: 15)
            let updates = app.buttons["settings.updates"]
            XCTAssertTrue(updates.waitForExistence(timeout: 10))
            if captureRow { capture("settings-update-offer") }
            updates.tap()
            XCTAssertTrue(app.descendants(matching: .any)["updates.card"].exists)
        }
        func get(_ endpoint: String) async throws -> Data {
            let (data, response) = try await URLSession.shared.data(from: URL(string: endpoint)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return data
        }
        func phase(_ name: String) async throws { _ = try await get(base + "/proof/updates/" + name) }
        func writes() async throws -> [[String: Any]] {
            let data = try await get(base + "/proof/writes")
            let all = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
            return all.filter { ($0["path"] as? String)?.hasPrefix("/api/updates/") == true }
        }

        try await phase("behind")
        app.launch()
        openUpdates(captureRow: true)
        let update = app.buttons["updates.install"]
        XCTAssertTrue(update.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["updates.testflight"].exists)
        capture("updates-testflight-first")
        update.tap()
        let alert = app.alerts["Update Panels?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        XCTAssertTrue(alert.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Running agents stop, then pick up again.")).firstMatch.exists)
        capture("updates-native-confirm")
        alert.buttons["Cancel"].tap()
        let before = try await writes()
        XCTAssertTrue(before.isEmpty)
        update.tap()
        alert.buttons["Update"].tap()
        XCTAssertTrue(app.readableText("Updating Panels.").waitForExistence(timeout: 10))
        capture("updates-native-progress")

        try await phase("failed")
        XCTAssertTrue(app.readableText("Not updated.").waitForExistence(timeout: 45))
        XCTAssertTrue(app.buttons["updates.continue"].exists, app.debugDescription)
        XCTAssertTrue(app.readableText("Panels is back as it was.").exists)
        XCTAssertTrue(app.readableText("The server kept its previous version.").exists)
        capture("updates-native-failed")
        app.buttons["updates.continue"].tap()
        XCTAssertTrue(app.buttons["updates.retry-server"].waitForExistence(timeout: 5))
        capture("updates-native-continued")
        app.buttons["updates.retry-server"].tap()
        XCTAssertTrue(app.readableText("Updating Panels.").waitForExistence(timeout: 10))
        let serverWrites = try await writes()
        XCTAssertEqual(serverWrites.compactMap { $0["path"] as? String },
                       ["/api/updates/install", "/api/updates/attempts/server-attempt/retry"])
        XCTAssertEqual((serverWrites.first?["body"] as? [String: Any])?["app_sha"] as? String, "offered-release")

        try await phase("complete")
        XCTAssertTrue(app.readableText("Panels is up to date").waitForExistence(timeout: 45))
        capture("updates-native-current")
        app.backButton.tap()
        app.openDestination("sidebar-review")
        try await phase("restart")
        XCTAssertTrue(app.readableText("Updating Panels.").waitForExistence(timeout: 40))
        _ = try await get(control + "/offline")
        XCTAssertTrue(app.readableText("Taking longer than usual.").waitForExistence(timeout: 25))
        XCTAssertFalse(app.buttons["server-unreachable.retry"].exists)
        capture("updates-native-late-from-another-device")
        _ = try await get(control + "/online")
        try await phase("machines")
        XCTAssertTrue(app.readableText("Taking longer than usual.").waitForNonExistence(timeout: 45))
        openUpdates()
        let retry = app.buttons["updates.retry-machines"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        XCTAssertTrue(app.readableText("Studio didn't update").exists)
        capture("updates-native-machine-failure")
        retry.tap()
        // The refusal appears before the status refresh finishes. Retry stays disabled until then.
        let deadline = Date().addingTimeInterval(10)
        XCTAssertTrue(app.descendants(matching: .any)["updates.error"].waitForExistence(timeout: 10))
        XCTAssertTrue(retry.wait(for: \.isEnabled, toEqual: true, timeout: max(0, deadline.timeIntervalSinceNow)))
        retry.tap()
        XCTAssertTrue(retry.waitForNonExistence(timeout: 10))
        let all = try await writes()
        XCTAssertEqual(all.count, 4)
        for request in all.suffix(2) {
            XCTAssertEqual(request["path"] as? String, "/api/updates/attempts/previous-attempt/machines/machine-failed/retry")
            XCTAssertNotNil(request["native_build"])
        }
    }
}
