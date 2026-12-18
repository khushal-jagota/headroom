import XCTest

/// One-off review: share a photo from Photos to a Manager, a video from Photos to the Chief,
/// and a link from Safari to the Chief, through the Panels share sheet. It needs a real
/// server at PANELS_SHARE_SERVER_URL with the Manager "Launch plan", a photo and a video in
/// the Simulator library, and an ad hoc signed build, so that the app and the extension
/// get their shared keychain group. The server's records prove what arrived.
final class ShareTargetTests: XCTestCase {
    @MainActor func testShareAPhotoAVideoAndALink() throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_SHARE_SERVER_URL"])
        // The app saves this address and publishes it for the share sheet.
        let panels = XCUIApplication()
        panels.launchArguments = ["--conversation-stub", base]
        panels.launch()
        XCTAssertTrue(panels.wait(for: .runningForeground, timeout: 10))
        _ = panels.buttons.firstMatch.waitForExistence(timeout: 10)
        panels.terminate()

        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        shareFromPhotos(photos, item: "Photo, ")
        let manager = photos.buttons.matching(NSPredicate(format: "label CONTAINS 'Launch plan'")).firstMatch
        XCTAssertTrue(manager.waitForExistence(timeout: 15), photos.debugDescription)
        capture(photos, "share-sheet-photo")
        manager.tap()
        type("Shared photo for the launch plan", in: photos)
        capture(photos, "share-sheet-photo-to-manager")
        send(from: photos)

        shareFromPhotos(photos, item: "Video, ")
        let video = photos.descendants(matching: .any).matching(NSPredicate(format: "label == 'Video'")).firstMatch
        XCTAssertTrue(video.waitForExistence(timeout: 30), photos.debugDescription)
        type("Shared clip for the Chief", in: photos)
        capture(photos, "share-sheet-video-to-chief")
        send(from: photos)
        photos.terminate()

        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.launch()
        safari.open(URL(string: base + "/api/meta")!)
        // Safari keeps Share in its page menu.
        let menu = safari.buttons["MoreMenuButton"]
        XCTAssertTrue(menu.waitForExistence(timeout: 15), safari.debugDescription)
        menu.tap()
        let share = safari.buttons.matching(NSPredicate(format: "label == 'Share'")).firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 10), safari.debugDescription)
        share.tap()
        openPanels(in: safari)
        let link = safari.staticTexts.matching(NSPredicate(format: "label CONTAINS '127.0.0.1'")).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 15), safari.debugDescription)
        capture(safari, "share-sheet-link-to-chief")
        send(from: safari)
    }

    @MainActor private func shareFromPhotos(_ photos: XCUIApplication, item prefix: String) {
        photos.launch()
        // A fresh Simulator shows What's New in Photos once, and Photos reopens on the
        // photo it last showed.
        let welcome = photos.buttons["Continue"]
        if welcome.waitForExistence(timeout: 3) { welcome.tap() }
        let back = photos.navigationBars.buttons["Back"]
        if back.waitForExistence(timeout: 2) { back.tap() }
        let item = photos.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info' AND label BEGINSWITH %@", prefix)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 15), photos.debugDescription)
        item.tap()
        let share = photos.buttons["Share"]
        XCTAssertTrue(share.waitForExistence(timeout: 10), photos.debugDescription)
        share.tap()
        openPanels(in: photos)
    }

    @MainActor private func type(_ text: String, in host: XCUIApplication) {
        let field = host.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Add a note…' OR label == 'Add a note…'")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), host.debugDescription)
        field.tap()
        field.typeText(text)
    }

    @MainActor private func send(from host: XCUIApplication) {
        // Send is ready at once; a send pressed while an item prepares waits for it.
        let send = host.buttons["share.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), host.debugDescription)
        XCTAssertTrue(send.isEnabled, host.debugDescription)
        send.tap()
        XCTAssertTrue(host.navigationBars["Panels"].waitForNonExistence(timeout: 60), host.debugDescription)
    }

    /// Picks Panels in the system share sheet; its icon can sit past the first few apps.
    @MainActor private func openPanels(in host: XCUIApplication) {
        let target = host.cells.matching(NSPredicate(format: "label == 'Panels'")).firstMatch
        let row = host.collectionViews.firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), host.debugDescription)
        if !target.waitForExistence(timeout: 5) || !target.isHittable {
            host.cells.matching(NSPredicate(format: "label == 'More'")).firstMatch.tap()
            let entry = host.cells.matching(NSPredicate(format: "label == 'Panels'")).firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 10), host.debugDescription)
            entry.tap()
        } else { target.tap() }
        XCTAssertTrue(host.navigationBars["Panels"].waitForExistence(timeout: 15), host.debugDescription)
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name; shot.lifetime = .keepAlways; add(shot)
    }
}
