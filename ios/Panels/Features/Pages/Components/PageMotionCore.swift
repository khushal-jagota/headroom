import SwiftUI

/// Each new chart target inherits the value and velocity on screen.
struct PageSpringValue {
    private let spring: Spring
    private let restDelta: Double
    private(set) var target: Double
    private var origin: Double
    private var velocity0 = 0.0
    private var start = 0.0
    private(set) var resting = true

    init(_ value: Double, spring: PanelsSpring = .move, restDelta: Double = 0.001) {
        self.spring = spring.spring
        self.restDelta = restDelta
        target = value
        origin = value
    }
    func value(at time: Double) -> Double {
        resting ? target : origin + spring.value(target: target - origin, initialVelocity: velocity0, time: max(0, time - start))
    }
    func velocity(at time: Double) -> Double {
        resting ? 0 : spring.velocity(target: target - origin, initialVelocity: velocity0, time: max(0, time - start))
    }
    mutating func animate(to next: Double, at time: Double, reduce: Bool = false) {
        if reduce { jump(next); return }
        let current = value(at: time), speed = velocity(at: time)
        origin = current; velocity0 = speed; target = next; start = time
        resting = abs(next - current) < restDelta && abs(speed) < restDelta * 2
        if resting { origin = next }
    }
    mutating func jump(_ next: Double) { target = next; origin = next; velocity0 = 0; resting = true }
    /// Settles once both the distance and the speed fall under the chart's rest thresholds.
    mutating func settle(at time: Double) -> Bool {
        if !resting, abs(value(at: time) - target) < restDelta, abs(velocity(at: time)) < restDelta * 2 { jump(target) }
        return resting
    }
}

extension View {
    /// Motion's `useInView({ once: true, amount })`: fires once the given share of this
    /// view lies inside the visible part of its scroll view.
    func pageInView(amount: Double, _ action: @escaping () -> Void) -> some View {
        onGeometryChange(for: Bool.self) { proxy in
            let frame = proxy.frame(in: .local)
            guard frame.height > 0, var visible = proxy.bounds(of: .scrollView) else { return true }
            // A folding disclosure clips what it holds, as `overflow: hidden` does for the web's observer.
            if let disclosure = proxy.bounds(of: .named(PageDisclosureSpace.name)) { visible = visible.intersection(disclosure) }
            return frame.intersection(visible).height / frame.height >= amount - 0.0001
        } action: { shown in if shown { action() } }
    }
}

enum PageDisclosureSpace { static let name = "page-disclosure" }

/// Lays its content out at a share of its natural height, top-aligned.
struct PageHeightReveal: Layout, Animatable {
    var fraction: Double
    var animatableData: Double { get { fraction } set { fraction = newValue } }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) ?? .zero
        return CGSize(width: proposal.width ?? size.width, height: size.height * max(0, fraction))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
        subview.place(at: CGPoint(x: bounds.minX, y: bounds.minY), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

/// A supporting chart's folding body, as the web's `.support-reveal`: it stays in place
/// while it opens and closes, its height moves on the disclosure spring inside a clip, and
/// it fades in as it opens and out as it closes. It leaves only once it is closed. A body
/// removed at once would leave its layout at once and draw over its neighbours until
/// its exit ended. `gap` is the space above the body, folded with it.
struct PageFold<Content: View>: View {
    let open: Bool
    var gap: CGFloat = 20
    @ViewBuilder let content: Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var present: Bool
    @State private var visible: Bool
    @State private var fraction: Double
    init(open: Bool, gap: CGFloat = 20, @ViewBuilder content: () -> Content) {
        self.open = open; self.gap = gap; self.content = content()
        _present = State(initialValue: open); _visible = State(initialValue: open); _fraction = State(initialValue: open ? 1 : 0)
    }
    var body: some View {
        PageHeightReveal(fraction: fraction) {
            if present { content.padding(.top, gap).opacity(visible ? 1 : 0) }
        }
        .clipped().coordinateSpace(.named(PageDisclosureSpace.name))
        .onChange(of: open) { _, open in
            guard !reduceMotion else { present = open; visible = open; fraction = open ? 1 : 0; return }
            if open {
                var instant = Transaction(); instant.disablesAnimations = true
                withTransaction(instant) { present = true }
                withAnimation(PanelsSpring.move.animation) { fraction = 1 }
                withAnimation(PanelsSpring.state.animation) { visible = true }
            } else {
                withAnimation(PanelsSpring.state.animation) { visible = false }
                withAnimation(PanelsSpring.move.animation, completionCriteria: .removed) { fraction = 0 } completion: {
                    if fraction == 0 { present = false }
                }
            }
        }
    }
}
