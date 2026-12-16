import UIKit

/// The app's haptic scale. Each case names a moment, and the scale owns how that moment
/// feels, the way `PanelsTheme.TypeScale` owns text. Quiet to strong:
///
/// - `selection`: a value changes within a set (segmented control, option row, check row,
///   tab, the inspected point of a chart).
/// - `tap`: a small acknowledgement that is not a commit (push or back navigation by the
///   owner's 2026-10-22 rule, Skip, remove an attachment, cancel a recording).
/// - `press`: a deliberate commit that starts work with a wait (sheet Save, Stop, install
///   an update, start or stop a recording, a long press that opens a menu).
/// - `snap`: a gesture crosses a threshold or settles at a rest point (swipe to skip, the
///   Sidebar settling after a drag, a chart hold beginning).
/// - `success`, `warning`, `error`: the outcome of something the owner started. `error`
///   plays only beside a visible reason.
///
/// One moment gets one haptic. Background updates, automatic loads and reconnects never
/// play. System controls (pull to refresh, switches, wheel pickers, alerts) keep their own
/// feedback and get nothing added.
enum Haptic {
    case selection, tap, press, snap, success, warning, error
}

/// The one place that plays haptics. No other file creates a feedback generator or uses
/// `sensoryFeedback`. UIKit generators play nothing when System Haptics is off or the app
/// is in the background, so the owner's setting always holds; Core Haptics would not
/// honor it and is not used.
@MainActor enum Haptics {
    static func play(_ haptic: Haptic) { player.play(haptic) }

    /// Wakes the Taptic Engine ahead of a haptic that must land on time: at the start of a
    /// drag that can cross a threshold, or when a write starts whose outcome will play.
    static func prepare(_ haptic: Haptic) { player.prepare(haptic) }

    /// Plays `error` only when an attempt left a new reason on screen. An attempt refused
    /// without a reason (busy, already sent, nothing to do), or one that leaves the reason
    /// already shown, stays silent.
    static func playError(shown: String?, now: String?) {
        if let now, now != shown { play(.error) }
    }

    private static let player = HapticPlayer()
}

/// Generators anchored to the key window with the view-based initializers (iOS 17.5), one
/// for each kind of feedback, kept so that `prepare()` has something to keep warm.
@MainActor private final class HapticPlayer {
    private weak var window: UIWindow?
    private var selection: UISelectionFeedbackGenerator?
    private var light: UIImpactFeedbackGenerator?
    private var medium: UIImpactFeedbackGenerator?
    private var rigid: UIImpactFeedbackGenerator?
    private var notification: UINotificationFeedbackGenerator?

    func play(_ haptic: Haptic) {
        guard anchor() else { return }
        switch haptic {
        case .selection: selection?.selectionChanged()
        case .tap: light?.impactOccurred()
        case .press: medium?.impactOccurred()
        case .snap: rigid?.impactOccurred()
        case .success: notification?.notificationOccurred(.success)
        case .warning: notification?.notificationOccurred(.warning)
        case .error: notification?.notificationOccurred(.error)
        }
    }

    func prepare(_ haptic: Haptic) {
        guard anchor() else { return }
        switch haptic {
        case .selection: selection?.prepare()
        case .tap: light?.prepare()
        case .press: medium?.prepare()
        case .snap: rigid?.prepare()
        case .success, .warning, .error: notification?.prepare()
        }
    }

    /// Builds the generators for the current key window, again when the window changes.
    /// Without a foreground window there is no one to feel a haptic, so nothing plays.
    private func anchor() -> Bool {
        guard let current = Self.keyWindow() else { return false }
        if current !== window {
            window = current
            selection = UISelectionFeedbackGenerator(view: current)
            light = UIImpactFeedbackGenerator(style: .light, view: current)
            medium = UIImpactFeedbackGenerator(style: .medium, view: current)
            rigid = UIImpactFeedbackGenerator(style: .rigid, view: current)
            notification = UINotificationFeedbackGenerator(view: current)
        }
        return true
    }

    private static func keyWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return active?.keyWindow ?? active?.windows.first
    }
}
