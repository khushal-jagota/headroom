import UIKit

// The share sheet builds the conversation composer's recorder, ConversationSpeech. These are
// the two app helpers it calls, as an extension can have them.

/// An extension cannot keep the screen awake, so the recorder holds nothing here.
@MainActor final class KeepAwake {
    static let shared = KeepAwake()
    func hold(_ holder: AnyObject) {}
    func release(_ holder: AnyObject) {}
}

/// The app's haptic moments (Core/Theme/Haptics.swift), played with the same generators.
enum Haptic {
    case selection, tap, press, snap, success, warning, error
}

@MainActor enum Haptics {
    static func play(_ haptic: Haptic) {
        switch haptic {
        case .selection: UISelectionFeedbackGenerator().selectionChanged()
        case .tap: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .press: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .snap: UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }
}
