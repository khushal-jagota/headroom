import SwiftUI
import UIKit

/// The app, Share and Live Activity use the same pairs as web/src/lib/motion/springs.ts.
/// Duration is the perceived duration, not the time it takes the spring to settle.
struct PanelsSpring {
    static let state = PanelsSpring(duration: 0.18, bounce: 0)
    static let move = PanelsSpring(duration: 0.32, bounce: 0)
    static let frame = PanelsSpring(duration: 0.4, bounce: 0.12)
    static let colour = PanelsSpring(duration: 0.5, bounce: 0)

    let animation: Animation
    let spring: Spring

    private init(duration: Double, bounce: Double) {
        animation = .spring(duration: duration, bounce: bounce)
        spring = Spring(duration: duration, bounce: bounce)
    }

    /// Let SwiftUI supply the physical parameters for UIKit's compositor.
    @MainActor func animator(initialVelocity: CGVector = .zero) -> UIViewPropertyAnimator {
        let timing = UISpringTimingParameters(mass: spring.mass, stiffness: spring.stiffness,
                                              damping: spring.damping, initialVelocity: initialVelocity)
        return UIViewPropertyAnimator(duration: spring.settlingDuration, timingParameters: timing)
    }
}
