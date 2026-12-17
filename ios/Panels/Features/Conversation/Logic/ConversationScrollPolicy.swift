/// Distances are points below the visible thread. A touch suspends following,
/// but only real distance shows Latest. Different show/hide distances prevent
/// flicker while a drag or a changing row hovers around the threshold.
enum ConversationScrollConfiguration {
    static let idleCheckInterval: Duration = .milliseconds(50)
    static let showLatestDistance: Double = 120
    static let nearLatestDistance: Double = 32
}

struct ConversationScrollPolicy {
    private(set) var followsLatest = true
    private(set) var returningToLatest = false
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    private(set) var userScrolling = false

    var shouldFollowContent: Bool { followsLatest && !userScrolling && !returningToLatest }

    mutating func beginGesture() {
        userScrolling = true
        followsLatest = false
        returningToLatest = false
    }

    mutating func measure(distance: Double) {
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

    mutating func receiveOutput() {
        if !followsLatest && !returningToLatest { hasNewOutput = true }
    }

    mutating func returnToLatest() {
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
