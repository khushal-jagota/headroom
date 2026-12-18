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
        // The first frame arrives after an entire frame spring could have played.
        let late = opened + 2
        sidebar.step(late, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, width * 0.9, "A late first frame skipped the close to its end")
        sidebar.step(late + 0.075, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, 0, "The close ended before its duration")
        XCTAssertLessThan(sidebar.offset, width, "The close did not move")
        sidebar.step(late + 1, frame: frame)
        XCTAssertEqual(sidebar.offset, 0)
        XCTAssertFalse(sidebar.shown, "The Sidebar stayed on screen after its close")
    }

    @MainActor func testClosingMidSlideCarriesTheOpeningSpeed() {
        let sidebar = SidebarPresentation()
        defer { sidebar.reset() }
        let frame = 1.0 / 60
        sidebar.show(width: width, reduceMotion: false)
        sidebar.step(0, frame: frame)
        sidebar.step(0.05, frame: frame)
        let position = sidebar.offset
        sidebar.hide(reduceMotion: false)
        XCTAssertEqual(sidebar.offset, position)
        sidebar.step(0.05 + frame, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, position, "The panel dropped its speed on reversal")
        sidebar.step(1, frame: frame)
        XCTAssertFalse(sidebar.shown)
    }

    // MARK: Card close

    /// Frames the test draws by hand, in order.
    @MainActor private final class Frames {
        var waiting: [() -> Void] = []
        func schedule(_ action: @escaping () -> Void) { waiting.append(action) }
        func draw() { let now = waiting; waiting = []; now.forEach { $0() } }
    }

    @MainActor private func steps(_ log: Recorder, _ frames: Frames) -> SidebarCardCloseSteps {
        SidebarCardCloseSteps(switchPage: { log.events.append("switch") }, end: { log.events.append("end") },
                              nextFrame: frames.schedule)
    }

    @MainActor private final class Recorder { var events: [String] = [] }

    /// The usual order: the switch on the next frame, a frame drawn with the new page, then
    /// the slide's end releases the page's heavy parts.
    @MainActor func testCardCloseSwitchesOnItsFrameAndEndsAfterTheSlide() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.frameArrived()
        XCTAssertEqual(log.events, ["switch"])
        frames.draw()
        XCTAssertEqual(log.events, ["switch"], "The close ended before its slide")
        close.slideEnded()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.slideEnded(); close.cutShort(); close.frameArrived()
        XCTAssertEqual(log.events, ["switch", "end"], "A step ran twice")
    }

    /// A busy main thread can hold the switch's frame past the slide's end. The switch then
    /// runs at the slide's end, and the heavy parts wait for a frame drawn with the new page.
    @MainActor func testHeavyPartsFollowTheSwitchWhenTheSlideEndsFirst() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.slideEnded()
        XCTAssertEqual(log.events, ["switch"], "The page mounted in full on the switch")
        frames.draw()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived()
        XCTAssertEqual(log.events, ["switch", "end"], "The late frame switched again")
    }

    /// The app leaves the foreground mid-close: the waiting switch runs at once, the close
    /// ends at once, and frames that come on return change nothing.
    @MainActor func testBackgroundMidCloseSwitchesAndEndsAtOnce() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.cutShort()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived(); frames.draw(); close.slideEnded()
        XCTAssertEqual(log.events, ["switch", "end"])
        XCTAssertTrue(close.ended)
    }

    /// A server change or a notification's page in the frame before the switch: the switch
    /// does not run, and the close still ends with its slide.
    @MainActor func testALaterDestinationDropsTheSwitch() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.dropSwitch()
        close.frameArrived()
        XCTAssertEqual(log.events, [], "A dropped switch ran")
        close.slideEnded()
        XCTAssertEqual(log.events, ["end"])
    }

    /// A long press marks its own press only. A release after it does not open the page, and a
    /// press that ends without an action (a cancel) leaves no mark for the next activation.
    func testALongPressTakesOnlyItsOwnPress() {
        var gate = SidebarChoiceGate()
        XCTAssertTrue(gate.opens(), "A tap did not open the page")

        gate.pressBegan(); gate.longPressed = true
        XCTAssertFalse(gate.opens(), "The release after Copy opened the page")
        gate.pressSettled()
        XCTAssertTrue(gate.opens())

        gate.pressBegan(); gate.longPressed = true
        gate.pressSettled()
        XCTAssertTrue(gate.opens(), "A cancelled long press swallowed the next VoiceOver activation")
    }
}
