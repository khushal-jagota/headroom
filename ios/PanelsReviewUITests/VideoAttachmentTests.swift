import XCTest

/// One-off review: Photos supplies an image and a video to the outbox across an offline relaunch.
/// Reuses the conversation loopback host. Camera capture needs a physical device.
final class VideoAttachmentTests: XCTestCase {
    @MainActor func testOfflineVideoSurvivesRelaunchAndLandsOnce() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        func proof(_ path: String) async throws -> Data {
            let (data, _) = try await URLSession.shared.data(from: URL(string: base + path)!)
            return data
        }
        _ = try await proof("/proof/reset")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base]
        app.launch()
        func openConversation() {
            let line = app.buttons["conversation-line"]
            XCTAssertTrue(line.waitForExistence(timeout: 10)); line.tap()
            XCTAssertTrue(app.buttons["Add attachment or command"].waitForExistence(timeout: 10))
        }
        func capture(_ name: String) {
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
        openConversation()
        let input = app.descendants(matching: .any).matching(identifier: "conversation-input").firstMatch
        input.tap(); input.typeText("Offline media proof")
        let plus = app.buttons["Add attachment or command"]
        func chooseMedia(_ kind: String) {
            plus.tap()
            let photos = app.buttons["Photos"]
            XCTAssertTrue(photos.waitForExistence(timeout: 6))
            XCTAssertTrue(app.buttons["Files"].exists)
            XCTAssertTrue(app.buttons["Command"].exists)
            if kind == "Photo" { capture("attachment-popover") }
            photos.tap()

            // The owned Simulator library includes a short video alongside photos.
            let media = app.descendants(matching: .any)
                .matching(NSPredicate(format: "label BEGINSWITH[c] %@", kind + ",")).firstMatch
            XCTAssertTrue(media.waitForExistence(timeout: 15), app.debugDescription)
            if kind == "Video" { capture("system-photos-picker") }
            media.tap()
        }
        chooseMedia("Photo")
        let composer = app.otherElements["conversation-composer-region"]
        let photo = composer.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Remove Picture.")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 20), app.debugDescription)

        chooseMedia("Video")
        let video = composer.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Remove Video.")).firstMatch
        XCTAssertTrue(video.waitForExistence(timeout: 20), app.debugDescription)
        let send = app.buttons["Send message"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        let ready = NSPredicate(format: "enabled == true")
        await fulfillment(of: [expectation(for: ready, evaluatedWith: send)], timeout: 20)
        capture("photo-and-video-in-draft")
        _ = try await proof("/proof/offline")
        send.tap()
        await fulfillment(of: [expectation(for: NSPredicate(format: "value == %@", ""), evaluatedWith: input)], timeout: 10)
        app.terminate()
        app.launch()
        openConversation()
        capture("video-restored-after-relaunch")
        _ = try await proof("/proof/online")
        var sends: [[String: Any]] = []
        for _ in 0..<30 {
            let value = try JSONSerialization.jsonObject(with: await proof("/proof/videos")) as! [String: Any]
            sends = value["sends"] as? [[String: Any]] ?? []
            if sends.count == 1 { break }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertEqual(sends.count, 1)
        let content = try XCTUnwrap(sends.first?["content"] as? [[String: Any]])
        let videoPieces = content.filter { $0["piece"] as? String == "attachment_upload" }
        XCTAssertEqual(videoPieces.count, 1)
        XCTAssertNil(videoPieces.first?["data"])
        let imagePieces = content.filter { $0["piece"] as? String == "image" }
        XCTAssertEqual(imagePieces.count, 1)
        let imageData = try XCTUnwrap(imagePieces.first?["data"] as? String)
        XCTAssertGreaterThan(Data(base64Encoded: imageData)?.count ?? 0, 0)
        // The stub turns the accepted send into the conversation's own row; wait for that row.
        var landed: [String: Any] = [:]
        for _ in 0..<40 {
            landed = try JSONSerialization.jsonObject(with: await proof("/proof/videos")) as! [String: Any]
            if (landed["own_rows"] as? Int ?? 0) >= 1 { break }
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTAssertEqual(landed["own_rows"] as? Int, 1)
        XCTAssertEqual((landed["sends"] as? [[String: Any]])?.count, 1)
        let thread = app.scrollViews["conversation-thread"]
        await fulfillment(of: [
            expectation(for: ready, evaluatedWith: thread.buttons["conversation-image"]),
            expectation(for: ready, evaluatedWith: thread.buttons["conversation-video"])
        ], timeout: 10)
        capture("photo-and-video-delivered")
    }
}
