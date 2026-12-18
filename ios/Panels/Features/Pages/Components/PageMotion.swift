import SwiftUI
import UIKit

/// A reading that changes with the system's numeric transition: the digits that change roll
/// the way the number moved. A held column's number moves the same way, on a short spring.
struct PageCounter: View {
    let block: PageJSON
    let value: Double?
    var size: CGFloat = PanelsTheme.PageKit.reading
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .largeTitle) private var scale: CGFloat = 1
    var body: some View {
        let font = size * scale
        let formatted = PageChartPresentation.format(block, value)
        Text(formatted).font(.system(size: font, weight: .medium)).monospacedDigit().lineLimit(1)
            .contentTransition(reduceMotion ? .identity : .numericText(value: value ?? 0))
            .animation(reduceMotion ? nil : PanelsTheme.PageKit.snappy, value: formatted)
            .foregroundStyle(PanelsTheme.strong)
            .accessibilityHidden(true)
            .overlay {
                // Keep the animated glyphs while the native text view owns selection.
                PanelsSelectableText(formatted, font: .monospacedDigitSystemFont(ofSize: font, weight: .medium), color: .clear, lineLimit: 1)
            }
    }
}

/// The web's range control: one highlight that slides between equal segments on the
/// snappy spring (Motion's shared `layoutId`), with no press dimming.
struct PageRangeSwitch: View {
    let choices: [(String, String)]
    @Binding var selection: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var index: Int { choices.firstIndex { $0.0 == selection } ?? 0 }
    var body: some View {
        HStack(spacing: 2) {
            ForEach(choices, id: \.0) { id, label in
                Button { if selection != id { selection = id; Haptics.play(.selection) } } label: {
                    Text(label).panelsScaledFont(size: 12, weight: .regular).frame(maxWidth: .infinity).frame(minHeight: 36).contentShape(Rectangle())
                }.buttonStyle(PagePlainPress()).foregroundStyle(selection == id ? PanelsTheme.strong : PanelsTheme.faint)
                    .accessibilityAddTraits(selection == id ? .isSelected : [])
            }
        }
        .background(alignment: .leading) {
            GeometryReader { geometry in
                let width = (geometry.size.width - CGFloat(max(0, choices.count - 1)) * 2) / CGFloat(max(1, choices.count))
                RoundedRectangle(cornerRadius: 12).fill(PanelsTheme.PageKit.selectedRange)
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(PanelsTheme.PageKit.grid))
                    .shadow(color: .black.opacity(0.2), radius: 1.5, y: 1)
                    .frame(width: width, height: geometry.size.height)
                    .offset(x: CGFloat(index) * (width + 2))
                    .animation(reduceMotion ? nil : PanelsTheme.PageKit.snappy, value: index)
            }
        }
        .padding(4).background(PanelsTheme.PageKit.range, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.white.opacity(0.024)))
        .accessibilityElement(children: .contain).accessibilityLabel("Time range")
    }
}

/// A button that shows no pressed state, like the web's plain buttons.
struct PagePlainPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

struct PageSaveFailure: View {
    let session: PageSession
    var body: some View {
        Group {
            if let error = session.saveError {
                VStack(alignment: .leading, spacing: 8) {
                    Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.error)
                    HStack(spacing: 16) {
                        Button("Retry save") { retry() }
                        Button("Discard edit") { Task { await session.discard() } }
                    }.disabled(session.busy)
                }.font(.footnote).accessibilityIdentifier("page-save-error")
            }
        }
        // Only the owner's own page writes fail here, so each new reason plays once.
        .onChange(of: session.saveError) { _, error in if error != nil { Haptics.play(.error) } }
    }
    /// A retry that fails for the same reason leaves the reason unchanged, so it plays here.
    private func retry() {
        let shown = session.saveError
        Task {
            await session.retry()
            if session.saveError == nil { Haptics.play(.success) } else if session.saveError == shown { Haptics.play(.error) }
        }
    }
}

struct PagePanel: ViewModifier {
    var padding: CGFloat = 24
    var radius: CGFloat = PanelsTheme.PageKit.cardRadius
    func body(content: Content) -> some View {
        content.padding(padding).frame(maxWidth: .infinity, alignment: .leading)
            .background(PanelsTheme.PageKit.surface, in: RoundedRectangle(cornerRadius: radius))
            .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(PanelsTheme.PageKit.border))
    }
}

/// The web clears retained touch inspection when the next tap lands outside the
/// chart. Observe that tap without cancelling the destination control's action.
struct PageInspectionDismissal: UIViewRepresentable {
    let clear: () -> Void
    func makeCoordinator() -> Coordinator { Coordinator(clear: clear) }
    func makeUIView(context: Context) -> Probe {
        let view = Probe(); view.isUserInteractionEnabled = false
        context.coordinator.probe = view
        view.changedWindow = { [weak coordinator = context.coordinator] in coordinator?.attach() }
        return view
    }
    func updateUIView(_ view: Probe, context: Context) { context.coordinator.clear = clear; context.coordinator.attach() }
    static func dismantleUIView(_ view: Probe, coordinator: Coordinator) { coordinator.detach() }
    final class Probe: UIView {
        var changedWindow: (() -> Void)?
        override func didMoveToWindow() { super.didMoveToWindow(); changedWindow?() }
    }
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var clear: () -> Void
        weak var probe: Probe?
        weak var window: UIWindow?
        lazy var tap = UITapGestureRecognizer(target: self, action: #selector(outsideTap))
        init(clear: @escaping () -> Void) { self.clear = clear }
        func attach() {
            guard window !== probe?.window else { return }
            detach(); window = probe?.window
            tap.delegate = self; tap.cancelsTouchesInView = false
            window?.addGestureRecognizer(tap)
        }
        func detach() { window?.removeGestureRecognizer(tap); window = nil }
        @objc func outsideTap() { clear() }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let probe, let window else { return false }
            return !probe.convert(probe.bounds, to: window).contains(touch.location(in: window))
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
    }
}
