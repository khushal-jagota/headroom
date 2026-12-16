import SwiftUI

/// Chart.js `easeInOutCubic`: the read-only bar chart's update curve.
struct PageCubicInOut: CustomAnimation {
    let duration: TimeInterval
    static func progress(_ t: Double) -> Double { t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2 }
    func animate<V: VectorArithmetic>(value: V, time: TimeInterval, context: inout AnimationContext<V>) -> V? {
        guard time < duration else { return nil }
        return value.scaled(by: Self.progress(time / duration))
    }
}

/// Svelte's `cubicOut`: 1 − (1 − t)³.
struct PageCubicOut: CustomAnimation {
    let duration: TimeInterval
    func animate<V: VectorArithmetic>(value: V, time: TimeInterval, context: inout AnimationContext<V>) -> V? {
        guard time < duration else { return nil }
        let t = time / duration
        return value.scaled(by: 1 - pow(1 - t, 3))
    }
}

/// A spring written the way the web's line chart writes it (`physical()` in
/// line-chart-integrated.tsx): Motion's visual duration as stiffness and damping,
/// with explicit rest thresholds.
struct PageSpringSpec {
    let spring: Spring
    let restDelta: Double
    let restSpeed: Double
    static func visual(_ visualDuration: Double, bounce: Double = 0, restDelta: Double = 0.001) -> Self {
        let root = 2 * Double.pi / (visualDuration * 1.2)
        return .init(spring: Spring(mass: 1, stiffness: root * root, damping: 2 * (1 - bounce) * root), restDelta: restDelta, restSpeed: restDelta * 2)
    }
    static let settle = visual(0.4)
    static let glide = visual(0.26, restDelta: 0.0001)
    static let follow = PageSpringSpec(spring: glide.spring, restDelta: 0.01, restSpeed: 0.02)
}

/// One spring-driven number, evaluated analytically at any time. Retargeting can
/// carry the current velocity, as Motion does for physical springs.
struct PageSpringValue {
    let spec: PageSpringSpec
    private(set) var target: Double
    private var origin: Double
    private var velocity0 = 0.0
    private var start = 0.0
    private(set) var resting = true
    init(_ value: Double, spec: PageSpringSpec) { self.spec = spec; target = value; origin = value }
    func value(at time: Double) -> Double {
        resting ? target : origin + spec.spring.value(target: target - origin, initialVelocity: velocity0, time: max(0, time - start))
    }
    func velocity(at time: Double) -> Double {
        resting ? 0 : spec.spring.velocity(target: target - origin, initialVelocity: velocity0, time: max(0, time - start))
    }
    mutating func animate(to next: Double, at time: Double, keepVelocity: Bool = true) {
        let current = value(at: time), speed = keepVelocity ? velocity(at: time) : 0
        origin = current; velocity0 = speed; target = next; start = time
        resting = abs(next - current) < spec.restDelta && abs(speed) < spec.restSpeed
        if resting { origin = next }
    }
    mutating func jump(_ next: Double) { target = next; origin = next; velocity0 = 0; resting = true }
    /// Settles once both the distance and the speed fall under Motion's rest thresholds.
    mutating func settle(at time: Double) -> Bool {
        if !resting, abs(value(at: time) - target) < spec.restDelta, abs(velocity(at: time)) < spec.restSpeed { jump(target) }
        return resting
    }
}

/// A cubic-bezier tween from the current value, as Motion and CSS transitions run.
struct PageTween {
    private(set) var target: Double
    private var origin: Double
    private var start = 0.0
    private var duration = 0.0
    private var delay = 0.0
    private var curve = UnitCurve.linear
    init(_ value: Double) { target = value; origin = value }
    var resting: Bool { duration == 0 }
    func value(at time: Double) -> Double {
        guard duration > 0 else { return target }
        let progress = min(1, max(0, (time - start - delay) / duration))
        return origin + (target - origin) * curve.value(at: progress)
    }
    mutating func animate(to next: Double, at time: Double, duration: Double, curve: UnitCurve, delay: Double = 0) {
        origin = value(at: time); target = next; start = time; self.duration = duration; self.curve = curve; self.delay = delay
        if duration <= 0 || origin == next { jump(next) }
    }
    mutating func jump(_ next: Double) { target = next; origin = next; duration = 0 }
    mutating func settle(at time: Double) -> Bool {
        if duration > 0, time >= start + delay + duration { jump(target) }
        return resting
    }
}

enum PageCurve {
    static let standard = UnitCurve.bezier(startControlPoint: .init(x: 0.22, y: 1), endControlPoint: .init(x: 0.36, y: 1))
    static let inOut = UnitCurve.bezier(startControlPoint: .init(x: 0.65, y: 0), endControlPoint: .init(x: 0.35, y: 1))
}

/// Animates a view's laid-out width between zero and its natural width, so
/// neighbours slide as content arrives or leaves (Motion's `width: 0 ↔ auto`).
struct PageWidthReveal: Layout, Animatable {
    var fraction: Double
    var animatableData: Double { get { fraction } set { fraction = newValue } }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(.unspecified) ?? .zero
        return CGSize(width: size.width * max(0, fraction), height: size.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
        let size = subview.sizeThatFits(.unspecified)
        subview.place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(size))
    }
}

struct PageWidthPresence: ViewModifier {
    let fraction: Double
    func body(content: Content) -> some View {
        PageWidthReveal(fraction: fraction) { content }.clipShape(PageHorizontalClip()).opacity(fraction)
    }
}

/// Clips sideways only, so a wheel's feathered window can reach past its line box.
struct PageHorizontalClip: Shape {
    func path(in rect: CGRect) -> Path { Path(rect.insetBy(dx: 0, dy: -rect.height)) }
}

extension AnyTransition {
    /// Motion's presence for counter columns: width and opacity from zero.
    static var pageWidth: AnyTransition { .modifier(active: PageWidthPresence(fraction: 0), identity: PageWidthPresence(fraction: 1)) }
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
                withAnimation(PanelsTheme.PageKit.disclosure) { fraction = 1 }
                withAnimation(PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.standardDuration)) { visible = true }
            } else {
                withAnimation(PanelsTheme.PageKit.easeInOut(PanelsTheme.PageKit.instantDuration)) { visible = false }
                withAnimation(PanelsTheme.PageKit.disclosure, completionCriteria: .removed) { fraction = 0 } completion: {
                    if fraction == 0 { present = false }
                }
            }
        }
    }
}
