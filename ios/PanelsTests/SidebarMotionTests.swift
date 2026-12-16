import XCTest
import QuartzCore
@testable import Panels

/// The Sidebar's release rule and its stretch past fully open. These numbers decide where
/// every drag lands, and a small edit to them changes the feel without breaking a screen walk.
final class SidebarMotionTests: XCTestCase {
    private let width: CGFloat = 342

    func testFlickGoesTheWayTheFingerMovedAndASlowReleaseGoesToTheNearerSide() {
        XCTAssertFalse(SidebarMotion.opens(offset: width * 0.9, velocity: -301, width: width), "A leftward flick closes from nearly open")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.1, velocity: 301, width: width), "A rightward flick opens from nearly hidden")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.6, velocity: -300, width: width), "300 pt/s is not a flick")
        XCTAssertFalse(SidebarMotion.opens(offset: width * 0.4, velocity: 0, width: width))
        XCTAssertFalse(SidebarMotion.opens(offset: width / 2, velocity: 0, width: width), "Exactly half closes")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.67, velocity: -200, width: width),
                      "A slow drag back of a third stays open; the old rule closed it")
    }

    func testPositionTracksOneToOneThenStretchesWithResistance() {
        XCTAssertEqual(SidebarMotion.position(-40, width: width), 0, "The panel never passes hidden")
        XCTAssertEqual(SidebarMotion.position(120, width: width), 120)
        XCTAssertEqual(SidebarMotion.position(width, width: width), width)
        let small = SidebarMotion.position(width + 10, width: width) - width
        let large = SidebarMotion.position(width + 400, width: width) - width
        XCTAssertGreaterThan(small, 0); XCTAssertLessThan(small, 10, "Past fully open the panel moves less than the finger")
        XCTAssertGreaterThan(large, small)
        XCTAssertLessThan(large, SidebarMotion.stretchLimit, "The stretch never passes its limit")
    }

    /// A second finger's tap on a card (a choice) or the button ends the first finger's drag:
    /// its later moves and release do nothing, and a rotation still fits an open Sidebar.
    @MainActor func testButtonAndChoiceEndADragUnderWay() {
        let sidebar = SidebarPresentation()
        sidebar.beginDrag()
        sidebar.drag(100, width: width)
        sidebar.hide(reduceMotion: false)
        sidebar.drag(250, width: width)
        XCTAssertEqual(sidebar.offset, 100, "The first finger moved the panel after a choice")
        XCTAssertFalse(sidebar.endDrag(velocity: 1000, width: width, reduceMotion: false), "The first finger's release reopened the Sidebar")
        XCTAssertFalse(sidebar.open)

        sidebar.beginDrag()
        sidebar.drag(50, width: width)
        sidebar.show(width: width, reduceMotion: false)
        sidebar.fit(width: 400)
        XCTAssertEqual(sidebar.offset, 400, "A rotation after the button skipped the fit")
    }

    /// Work on the main thread can delay a motion's first frame. The motion then plays from
    /// its start, and does not skip to where the clock says it should be.
    @MainActor func testAMotionStartsItsClockOnItsFirstDrawnFrame() {
        let sidebar = SidebarPresentation()
        defer { sidebar.reset() }
        let frame = 1.0 / 60
        sidebar.show(width: width, reduceMotion: false)
        let opened = CACurrentMediaTime() + 0.5
        sidebar.step(opened, frame: frame)
        sidebar.step(opened + 1, frame: frame)
        XCTAssertEqual(sidebar.offset, width)

        sidebar.hide(reduceMotion: false)
        // The first frame shows 0.2 s after the choice, longer than the whole 0.15 s close.
        let late = CACurrentMediaTime() + 0.2
        sidebar.step(late, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, width * 0.9, "A late first frame skipped the close to its end")
        sidebar.step(late + 0.075, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, 0, "The close ended before its duration")
        XCTAssertLessThan(sidebar.offset, width, "The close did not move")
        sidebar.step(late + 0.2, frame: frame)
        XCTAssertEqual(sidebar.offset, 0)
        XCTAssertFalse(sidebar.shown, "The Sidebar stayed on screen after its close")
    }
}
