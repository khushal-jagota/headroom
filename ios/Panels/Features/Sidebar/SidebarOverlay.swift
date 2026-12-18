import SwiftUI
import Observation
import QuartzCore
import UIKit

/// Where the Sidebar is and how it moves. One offset, from 0 (hidden) to the panel width
/// (open), places the panel, the dim and the shadow. A finger sets it directly. A release,
/// the button, a tap on the dim and a choice animate it here frame by frame, so the offset
/// is always where the panel is on screen and a finger can catch it mid-slide. Each motion
/// starts its clock on its first drawn frame, so a frame that comes late plays the whole
/// motion instead of skipping to its end. A choice that opens another page closes with
/// `SidebarCardClose` instead, because that close must keep moving while the page builds.
@MainActor @Observable final class SidebarPresentation {
    /// The panel's distance out from hidden, in points. Past the width only while stretched.
    private(set) var offset: CGFloat = 0
    /// The Sidebar layer's opacity. Below 1 only while Reduce Motion fades it.
    private(set) var opacity: Double = 1
    /// True while the Sidebar is on screen at all: resting open, under a finger, or sliding.
    private(set) var shown = false
    /// Where the Sidebar rests or is going. A finger does not change it until release.
    private(set) var open = false

    @ObservationIgnored private var motion: Motion?
    @ObservationIgnored private var dragStart: CGFloat = 0
    /// True between a drag's start and its release. A reset ends it, and the rest of that drag does nothing.
    @ObservationIgnored private var dragging = false
    @ObservationIgnored private lazy var ticker = FrameTicker { [weak self] now, frame in self?.step(now, frame: frame) }

    /// Each motion's start is nil until its first frame is drawn.
    private enum Motion {
        /// A release: a spring with no bounce that starts at the finger's speed.
        case spring(from: CGFloat, to: CGFloat, velocity: CGFloat, start: CFTimeInterval?)
        /// The button, a tap on the dim or a choice: the approved timing curves.
        case curve(from: CGFloat, to: CGFloat, duration: Double, curve: UnitCurve, start: CFTimeInterval?)
        /// Reduce Motion: the layer fades in or out where it is.
        case fade(from: Double, to: Double, start: CFTimeInterval?)

        var start: CFTimeInterval? {
            switch self { case let .spring(_, _, _, start), let .curve(_, _, _, _, start), let .fade(_, _, start): start }
        }

        func started(at time: CFTimeInterval) -> Motion {
            switch self {
            case let .spring(from, to, velocity, _): .spring(from: from, to: to, velocity: velocity, start: time)
            case let .curve(from, to, duration, curve, _): .curve(from: from, to: to, duration: duration, curve: curve, start: time)
            case let .fade(from, to, _): .fade(from: from, to: to, start: time)
            }
        }
    }

    private static let settle = Spring(duration: 0.3, bounce: 0)
    private static let openCurve = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.2, y: 0.7), endControlPoint: UnitPoint(x: 0.5, y: 1))
    private static let closeCurve = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.4, y: 0), endControlPoint: UnitPoint(x: 1, y: 1))
    private static let openDuration = 0.22
    private static let closeDuration = PanelsTheme.Motion.base

    /// How far out the panel is, from 0 to 1, for the dim and the shadow.
    func progress(width: CGFloat) -> CGFloat { width > 0 ? min(1, offset / width) : 0 }

    // MARK: Finger

    /// A finger takes the panel where it is, even mid-slide.
    func beginDrag() {
        stop()
        dragStart = offset
        dragging = true
        opacity = 1
        shown = true
    }

    func drag(_ translation: CGFloat, width: CGFloat) {
        guard dragging else { return }
        offset = SidebarMotion.position(dragStart + translation, width: width)
    }

    /// Returns true when the release leaves the Sidebar open.
    @discardableResult func endDrag(velocity: CGFloat, width: CGFloat, reduceMotion: Bool) -> Bool {
        guard dragging else { return false }
        dragging = false
        let opens = SidebarMotion.opens(offset: offset, velocity: velocity, width: width)
        open = opens
        let target = opens ? width : 0
        if reduceMotion {
            if opens { offset = target; finish() } else { start(.fade(from: 1, to: 0, start: nil)) }
            return opens
        }
        // A stretched panel returns without first travelling further out.
        let speed = offset > width ? min(velocity, 0) : velocity
        start(.spring(from: offset, to: target, velocity: speed, start: nil))
        return opens
    }

    // MARK: Button, dim and choice

    /// The button, a tap on the dim and a choice end any drag under way, so a second
    /// finger's tap and the first finger's drag do not both move the panel.
    func show(width: CGFloat, reduceMotion: Bool) {
        dragging = false
        open = true
        shown = true
        if reduceMotion {
            let from = shownOpacity
            opacity = from
            offset = width
            start(.fade(from: from, to: 1, start: nil))
        } else {
            opacity = 1
            start(.curve(from: offset, to: width, duration: Self.openDuration, curve: Self.openCurve, start: nil))
        }
    }

    func hide(reduceMotion: Bool) {
        dragging = false
        guard shown else { return }
        open = false
        if reduceMotion {
            start(.fade(from: opacity, to: 0, start: nil))
        } else {
            opacity = 1
            start(.curve(from: offset, to: 0, duration: Self.closeDuration, curve: Self.closeCurve, start: nil))
        }
    }

    /// Hidden at once, with no motion: a server change or a notification's page.
    func reset() {
        stop()
        dragging = false
        open = false
        settleClosed()
    }

    /// A new panel width, after a rotation: an open Sidebar rests fully open at it.
    func fit(width: CGFloat) {
        guard open, !dragging else { return }
        stop()
        offset = width
        opacity = 1
    }

    // MARK: Frames

    /// A fade from hidden starts clear; a fade that reverses starts where it is.
    private var shownOpacity: Double { motion == nil && offset == 0 ? 0 : opacity }

    private func start(_ next: Motion) {
        motion = next
        ticker.start()
    }

    private func stop() {
        motion = nil
        ticker.stop()
    }

    /// `now` is the time the frame will show, and `frame` is one frame's length.
    func step(_ now: CFTimeInterval, frame: CFTimeInterval) {
        guard var motion else { return ticker.stop() }
        // The first drawn frame shows one frame of progress.
        if motion.start == nil { motion = motion.started(at: now - frame); self.motion = motion }
        switch motion {
        case let .spring(from, to, velocity, start?):
            let time = now - start
            let value = from + Self.settle.value(target: to - from, initialVelocity: velocity, time: time)
            // The panel stops at its rest the moment it reaches it, so it never bounces.
            if (value - to) * (from - to) <= 0 || time >= Self.settle.settlingDuration(target: to - from, initialVelocity: velocity, epsilon: 0.5) {
                offset = to
                finish()
            } else {
                offset = value
            }
        case let .curve(from, to, duration, curve, start?):
            let fraction = min(1, (now - start) / duration)
            offset = from + (to - from) * CGFloat(curve.value(at: fraction))
            if fraction >= 1 { finish() }
        case let .fade(from, to, start?):
            let fraction = min(1, (now - start) / Self.closeDuration)
            opacity = from + (to - from) * fraction
            if fraction >= 1 { finish() }
        case .spring(_, _, _, nil), .curve(_, _, _, _, nil), .fade(_, _, nil):
            break
        }
    }

    private func finish() {
        stop()
        if !open { settleClosed() }
    }

    private func settleClosed() {
        offset = 0
        opacity = 1
        shown = false
    }
}

/// Calls back once per screen frame while started.
@MainActor private final class FrameTicker: NSObject {
    private var link: CADisplayLink?
    /// The time the frame will show, and one frame's length.
    private let tick: @MainActor (CFTimeInterval, CFTimeInterval) -> Void

    init(tick: @escaping @MainActor (CFTimeInterval, CFTimeInterval) -> Void) { self.tick = tick }

    func start() {
        guard link == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        // ProMotion screens settle at their full rate, as the finger moves.
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    @objc private func frame(_ link: CADisplayLink) { tick(link.targetTimestamp, link.targetTimestamp - link.timestamp) }
}

/// The close after a choice that opens another page. Building that page holds the main
/// thread for a moment, and a close that the main thread draws stops while it waits. So this
/// close takes a picture of the panel, hands its slide to Core Animation at once, and switches
/// the page on a later frame. The slide then runs on its own while the page builds, and the
/// page shows under the panel as it closes.
///
/// The close always ends. The slide's end, the app leaving the foreground and a timeout each
/// end it, and whichever comes first removes the picture and the shade.
@MainActor final class SidebarCardClose {
    /// The page switch and the close's end, apart from the views.
    private(set) var steps: SidebarCardCloseSteps!
    private var views: [UIView] = []
    private var animators: [UIViewPropertyAnimator] = []
    private var observers: [NSObjectProtocol] = []

    private init() {}

    /// Starts the close. It returns nil when it cannot take the picture, and the caller then
    /// closes the Sidebar the usual way. `switchPage` runs on the first frame after this turn's
    /// changes are committed on which `ready` is true, at most `readyFrames` frames later, unless
    /// `dropSwitch()` comes first. `end` runs once, when the slide is over and a frame after the
    /// switch is drawn.
    static func start(panelOffset: CGFloat, dim: CGFloat, ready: @escaping () -> Bool = { true },
                      switchPage: @escaping () -> Void, end: @escaping () -> Void) -> SidebarCardClose? {
        guard panelOffset > 0,
              let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return nil }
        // The panel's colour reaches past the leading safe area to the screen edge.
        let visible = window.safeAreaInsets.left + panelOffset
        let frame = CGRect(x: 0, y: 0, width: visible, height: window.bounds.height)
        guard let panel = window.resizableSnapshotView(from: frame, afterScreenUpdates: false, withCapInsets: .zero) else { return nil }
        let close = SidebarCardClose()
        close.steps = SidebarCardCloseSteps(switchPage: switchPage, end: {
            close.stopWatching()
            end()
        })
        panel.frame = frame
        // The same shadow as the live panel. A SwiftUI shadow radius is twice a layer's.
        panel.layer.shadowColor = UIColor.black.cgColor
        panel.layer.shadowOpacity = Float(0.65 * dim)
        panel.layer.shadowRadius = 10.5
        panel.layer.shadowOffset = CGSize(width: 18, height: 0)
        panel.accessibilityElementsHidden = true
        window.addSubview(panel)
        close.views.append(panel)
        let slide = closeAnimator()
        slide.addAnimations { panel.frame.origin.x = -visible }
        // An interrupted slide also reports here, with a position other than the end.
        slide.addCompletion { _ in
            close.removeViews()
            close.steps.slideEnded()
        }
        slide.startAnimation()
        close.animators.append(slide)
        // Commit the slide now, so it moves even if the rest of this turn runs long. The
        // picture covers the live panel exactly, so this commit changes nothing on screen.
        CATransaction.flush()
        // The shade takes over from the live dim, which leaves with the live Sidebar in this
        // turn's own commit. Committed with the slide, it would darken the page twice.
        // Its colour fades, not its alpha: a view takes touches by its final values, and
        // a shade that stays opaque to touches keeps a quick second tap off the page below.
        let shade = UIView(frame: window.bounds)
        shade.backgroundColor = .black.withAlphaComponent(0.55 * dim)
        shade.accessibilityElementsHidden = true
        window.insertSubview(shade, belowSubview: panel)
        close.views.append(shade)
        let fade = closeAnimator()
        fade.addAnimations { shade.backgroundColor = .black.withAlphaComponent(0) }
        fade.startAnimation()
        close.animators.append(fade)
        // A display link pauses in the background, and an animation can stop there without
        // its completion. Leaving the foreground cuts the close short at once.
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            close.observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { close.cutShort() }
            })
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + duration + timeoutMargin) { close.cutShort() }
        close.arrive(ready: ready, frames: readyFrames)
        return close
    }

    /// The page switch waits for `ready`, a few frames at most.
    private func arrive(ready: @escaping () -> Bool, frames: Int) {
        NextFrame.run { [self] in
            if ready() || frames == 0 { steps.frameArrived() } else { arrive(ready: ready, frames: frames - 1) }
        }
    }

    /// A later choice, a notification's page or a server change replaced this close's page.
    func dropSwitch() { steps.dropSwitch() }

    /// The background or the timeout: remove the views and end the close now.
    private func cutShort() {
        removeViews()
        steps.cutShort()
    }

    /// Only the first call does anything.
    private func removeViews() {
        for animator in animators where animator.state == .active { animator.stopAnimation(true) }
        animators = []
        views.forEach { $0.removeFromSuperview() }
        views = []
    }

    private func stopWatching() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
    }

    /// The Sidebar's close length.
    static let duration = PanelsTheme.Motion.base
    /// How many frames the page switch waits, at most, for its page's reads to start.
    static let readyFrames = 6
    /// How long past its length a close waits for its own end before it is cut short.
    static let timeoutMargin: TimeInterval = 0.5

    /// The Sidebar's close curve.
    private static func closeAnimator() -> UIViewPropertyAnimator {
        UIViewPropertyAnimator(duration: duration,
            timingParameters: UICubicTimingParameters(controlPoint1: CGPoint(x: 0.4, y: 0), controlPoint2: CGPoint(x: 1, y: 1)))
    }
}

/// The order of a card close's steps. The page switch runs at most once, and never after a
/// later destination dropped it. The page's heavy parts wait for the slide's end and for a
/// frame drawn after the switch, so they never mount in the same frame as the switch. The
/// close ends exactly once.
@MainActor final class SidebarCardCloseSteps {
    private var switchPage: (() -> Void)?
    private var end: (() -> Void)?
    private var slideOver = false
    private var switchDrawn = false
    private let nextFrame: (@escaping () -> Void) -> Void

    init(switchPage: @escaping () -> Void, end: @escaping () -> Void,
         nextFrame: @escaping (@escaping () -> Void) -> Void = { NextFrame.run($0) }) {
        self.switchPage = switchPage
        self.end = end
        self.nextFrame = nextFrame
    }

    var ended: Bool { end == nil }

    /// The first frame after the tap's turn.
    func frameArrived() { runSwitch() }

    /// Another destination came first. The switch does not run.
    func dropSwitch() {
        guard switchPage != nil else { return }
        switchPage = nil
        switchDrawn = true
        release()
    }

    /// The slide reached its end, or an interruption stopped it. If the main thread was busy
    /// and the switch still waits, it runs now, and the end waits for a frame drawn with it.
    func slideEnded() {
        slideOver = true
        runSwitch()
        release()
    }

    /// The app left the foreground, or the timeout passed. A waiting switch runs now, and the
    /// close ends without waiting for frames, which a paused screen does not draw.
    func cutShort() {
        slideOver = true
        if let switchPage {
            self.switchPage = nil
            switchPage()
        }
        switchDrawn = true
        release()
    }

    private func runSwitch() {
        guard let switchPage else { return }
        self.switchPage = nil
        switchPage()
        nextFrame { [self] in
            switchDrawn = true
            release()
        }
    }

    private func release() {
        guard slideOver, switchDrawn, let end else { return }
        self.end = nil
        end()
    }
}

/// Runs an action once, on the first screen frame that starts after the call.
@MainActor final class NextFrame: NSObject {
    private let action: () -> Void
    private let called = CACurrentMediaTime()
    private init(_ action: @escaping () -> Void) { self.action = action }

    static func run(_ action: @escaping () -> Void) {
        // The link keeps its target until it is invalidated.
        CADisplayLink(target: NextFrame(action), selector: #selector(fire(_:))).add(to: .main, forMode: .common)
    }

    @objc private func fire(_ link: CADisplayLink) {
        // A new link can fire at once for a frame that started before the call, before this
        // turn's changes are committed. That frame is skipped.
        guard link.timestamp > called else { return }
        link.invalidate()
        action()
    }
}

extension EnvironmentValues {
    /// True while the Sidebar closes over the page that a choice opened.
    @Entry var sidebarPageArriving = false
}

/// A heavy part of a page that the Sidebar opens, such as its Tickets, its sections or its
/// chat dock. It mounts when the Sidebar's close ends, so the page's frame alone builds
/// under the closing panel. Once mounted, it stays.
struct AfterSidebarClose<Content: View>: View {
    @Environment(\.sidebarPageArriving) private var arriving
    @State private var mounted = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        if mounted || !arriving {
            content().onAppear { mounted = true }
        }
    }
}

/// The dim and the sliding panel. It alone reads the offset, so a moving finger redraws
/// the Sidebar, not the shell.
struct SidebarOverlay: View {
    let presentation: SidebarPresentation
    let width: CGFloat
    let current: AppDestination
    let reviewBadge: Int
    let settingsPlace: SettingsPlace?
    let select: (AppDestination) -> Void
    let openSettings: (SettingsPlace) -> Void
    let close: () -> Void
    let beginDrag: () -> Void
    let drag: (CGFloat) -> Void
    let endDrag: (CGFloat) -> Void

    var body: some View {
        let shown = presentation.progress(width: width)
        ZStack(alignment: .leading) {
            Color.black.opacity(0.55 * shown).ignoresSafeArea()
                .onTapGesture { close() }
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel("Close sidebar")
            SidebarView(current: current, reviewBadge: reviewBadge, settingsPlace: settingsPlace, select: select, openSettings: openSettings)
                .frame(width: width)
                // The colour reaches past the leading edge, so a stretched panel leaves no gap.
                .background(PanelsTheme.Web.surface.padding(.leading, -SidebarMotion.stretchLimit).ignoresSafeArea())
                .shadow(color: .black.opacity(0.65 * shown), radius: 21, x: 18)
                .offset(x: presentation.offset - width)
        }
        .opacity(presentation.opacity)
        // The dim and the panel form one modal container, so VoiceOver keeps the dim's
        // "Close sidebar" button and leaves the page beneath.
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("sidebar-layer")
        .gesture(SidebarPan(began: beginDrag, changed: drag, ended: endDrag))
        .accessibilityAction(.escape) { close() }
    }
}

/// The drag over the whole Sidebar layer, the panel and the dim. It claims only a drag
/// that starts mostly sideways, so the card lists keep vertical drags. Its claim cancels
/// the touch for the view under the finger, so a card under a drag does not open.
private struct SidebarPan: UIGestureRecognizerRepresentable {
    let began: () -> Void
    let changed: (CGFloat) -> Void
    /// The release speed, in points per second.
    let ended: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let translation = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began: began(); changed(translation)
        case .changed: changed(translation)
        case .ended: ended(recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y)
        }

        /// A scroll view under the finger waits until this drag has declined.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other.view is UIScrollView
        }
    }
}
