import Foundation

/// Distances are points below the visible thread. A touch suspends following,
/// but only real distance shows Latest. Different show/hide distances prevent
/// flicker while a drag or a changing row hovers around the threshold.
enum ConversationScrollConfiguration {
    static let idleCheckInterval: Duration = .milliseconds(50)
    static let showLatestDistance: Double = 120
    static let nearLatestDistance: Double = 32
    /// After a tap, the newest line counts as still in sight only this close to the bottom.
    static let stillAtLatestDistance: Double = 1
}

struct ConversationScrollPolicy {
    private(set) var followsLatest = true
    private(set) var returningToLatest = false
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    private(set) var userScrolling = false
    /// A tap stopped following, so that what it opened grows below the tapped row.
    /// It lasts until output finds the newest line in sight, or the reader scrolls.
    private(set) var heldForTap = false
    private var distance: Double = 0

    var shouldFollowContent: Bool { followsLatest && !userScrolling && !returningToLatest }

    mutating func beginGesture() {
        userScrolling = true
        followsLatest = false
        returningToLatest = false
        heldForTap = false
    }

    /// A tap opens or closes something in place. Following would pin the bottom edge and
    /// push the tapped row up, so the view holds still until the next output.
    mutating func tap() {
        guard shouldFollowContent else { return }
        followsLatest = false
        heldForTap = true
    }

    mutating func measure(distance: Double) {
        self.distance = distance
        // A following scroll may briefly measure the old offset against new
        // content. That is a layout update, not the reader leaving the bottom.
        guard !shouldFollowContent else { return }
        if distance <= ConversationScrollConfiguration.nearLatestDistance {
            showLatest = false
            hasNewOutput = false
        } else if distance > ConversationScrollConfiguration.showLatestDistance {
            showLatest = true
        }
    }

    mutating func endGesture(distance: Double) {
        userScrolling = false
        followsLatest = distance <= ConversationScrollConfiguration.nearLatestDistance
        measure(distance: distance)
        if followsLatest { showLatest = false; hasNewOutput = false }
    }

    /// Output after a tap follows again once the newest line is back in sight, for example
    /// after the row closes. While something opened past the bottom, the reader is reading that.
    mutating func receiveOutput() {
        if heldForTap && distance <= ConversationScrollConfiguration.stillAtLatestDistance {
            heldForTap = false
            followsLatest = true
            return
        }
        if !followsLatest && !returningToLatest { hasNewOutput = true }
    }

    mutating func returnToLatest() {
        heldForTap = false
        userScrolling = false
        followsLatest = true
        returningToLatest = true
    }

    /// Called after native scrolling settles. Growth during the animation still
    /// belongs to this return; the view aligns once to the current bottom edge.
    mutating func finishReturn() {
        guard returningToLatest else { return }
        returningToLatest = false
        showLatest = false
        hasNewOutput = false
    }
}

/// The scroll place the reading-row hold asked for, kept until the thread is measured again
/// after the scroll lands. Holds asked before that add up from it, not from a stale measure.
/// Places count from the top of the content, as `ScrollPosition.scrollTo(y:)` does.
struct ConversationHeldScroll {
    private(set) var target: Double?
    /// The measured place the first of these holds started from.
    private var start: Double = 0

    /// The place to scroll to after the reading row moved by `moved` in the content.
    /// The top of the content is as far up as a scroll can go.
    mutating func hold(moved: Double, measured: Double) -> Double {
        if target == nil { start = measured }
        let next = max(0, (target ?? measured) + moved)
        target = next
        return next
    }

    /// A new measure ends the target once the scroll has landed: at the target, or anywhere
    /// else the list clamped it to. A measure still at the start means the scroll is pending.
    mutating func measure(_ offset: Double) {
        guard let target else { return }
        if abs(offset - target) < 0.5 || abs(offset - start) >= 0.5 { self.target = nil }
    }

    /// The reader took over the scroll.
    mutating func release() { target = nil }
}

/// The row the reader is on and where it sits in the thread's content. Plain storage, not
/// observed: every row reports its place on each layout, which must not redraw the thread.
@MainActor final class ConversationReadingRow {
    nonisolated static let space = "conversation-thread-content"
    /// A row's top in the thread's content and on the screen.
    struct Place: Equatable {
        let top: CGFloat
        let onScreen: CGFloat
        let bottomOnScreen: CGFloat
        let gap: CGFloat
    }
    struct Page {
        let id: String
        let screen: CGFloat
        let token = UUID()
        var requested = false
    }
    var page: Page?

    /// Called by the thread after insertion, even if the lazy list has
    /// already discarded the old row and cannot report its geometry.
    func seekPage(_ seek: (String) -> Void) {
        guard let page, !page.requested else { return }
        self.page?.requested = true
        seek(page.id)
        // Loading can finish long before SwiftUI lays out the insertion.
        // Give the seek its full time even on a slow first layout.
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            self?.expirePage(page.token)
        }
    }

    func expirePage(_ token: UUID) {
        if page?.token == token { page = nil }
    }

    /// The row and offset can arrive in either order. Compare the padded
    /// edge and the inset-adjusted viewport top in content coordinates.
    func restoredOffset() -> CGFloat? {
        guard let page, page.requested, let place = places[page.id],
              abs(place.top - place.gap - offset) <= 0.5 else { return nil }
        self.page = nil
        let target = place.top - page.screen
        return abs(target - offset) > 0.5 ? target : nil
    }

    func visibleIDs() -> Set<String>? {
        guard height > 0 else { return nil }
        let visible = Set(places.compactMap { isVisible($0.value) ? $0.key : nil })
        return visible.isEmpty && held.target != nil ? nil : visible
    }

    var height: CGFloat = 0
    var id: String?
    /// The scroll place as last measured, and the place the hold asked for since then.
    var offset: Double = 0
    var held = ConversationHeldScroll()
    var places: [String: Place] = [:]

    // A cached row can still report a screen position from before a long jump.
    // Only positions from this viewport can choose the reader or the trim edge.
    // Row frames can land at the held position before the scroll view
    // reports its offset. The old offset would reject every visible row.
    func isVisible(_ place: Place) -> Bool {
        place.bottomOnScreen > 0 && place.onScreen < height &&
            abs(place.top - place.onScreen - (held.target ?? offset)) <= 0.5
    }
}
