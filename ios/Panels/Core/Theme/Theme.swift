import SwiftUI
import UIKit

/// Mirrors assets/tokens.css. Typography uses Dynamic Type; motion never bounces.
enum PanelsTheme {
    static let surface = Color(hex: 0x151515)
    static let raised = Color(hex: 0x1c1c1c)
    static let recessed = Color(hex: 0x111111)
    static let ink = Color(hex: 0x111318)
    static let strong = Color(hex: 0xf2f2f2)
    static let text = Color(hex: 0xd8d8d8)
    static let muted = Color(hex: 0xbfbfbf)
    static let faint = Color(hex: 0x8e8e8e)
    static let accent = Color(hex: 0x9aadd2)
    static let accentSurface = Color(hex: 0x222a38)
    static let accentText = Color(hex: 0xdce6f8)
    static let success = Color(hex: 0x7fa564)
    static let error = Color(hex: 0xd85d5d)
    static let border = Color.white.opacity(0.10)
    /// The approved web presentation, scoped to Workspace and proposal decisions.
    enum Web {
        static let surface = Color(hex: 0x121212)
        static let surface2 = Color(hex: 0x1a1a1a)
        static let raised = Color(hex: 0x242424)
        static let recessed = Color(hex: 0x0e0e0e)
        static let composer = Color(hex: 0x2a2a2a)
        static let rail = Color(hex: 0x1b1b1b)
        static let selected = Color(hex: 0x353535)
        static let hover = Color(hex: 0x272727)
        static let strong = Color(hex: 0xececec)
        static let text = Color(hex: 0xdadada)
        static let secondary = Color(hex: 0xa7a7a7)
        static let tertiary = Color(hex: 0x8c8c8c)
        static let faint = Color(hex: 0x626262)
        static let railTitle = Color(hex: 0xc2c2c2)
        static let railRow = Color(hex: 0x949494)
        static let border = Color.white.opacity(0.08)
        static let code = Color.white.opacity(0.03)
        /// A proposal or ask card: one step lighter than the page.
        static let cardFill = Color.white.opacity(0.045)
        static let errorSurface = Color(hex: 0x382226)
        static let errorText = Color(hex: 0xf0c9c6)
        /// The summary screen's second line.
        static let heroMuted = Color(hex: 0x8a8a93)
        static let accent = PanelsTheme.accent
        static let success = PanelsTheme.success
        static let attention = PanelsTheme.PageKit.attention
        static let error = Color(hex: 0xc97c77)
        static let pageTitleSize: CGFloat = 26
        static let bodySize: CGFloat = 14
        static let rowSize: CGFloat = 13.5
        static let smallSize: CGFloat = 12.5
        static let cardRadius: CGFloat = 12
        static let cardPadding: CGFloat = 20
        static func statusTone(_ status: String) -> Color {
            switch status { case "bad": error; case "attention": attention; case "good": success; default: tertiary }
        }
        enum Rail {
            enum Motion {
                static let space = 0.34
            }
            static let inset: CGFloat = 8
            static let gap: CGFloat = 8
            static let padding: CGFloat = 4
            static let textInset: CGFloat = 10
            static let titleSize: CGFloat = 18
            static let titleLine: CGFloat = 24
            static let hazeHeight: CGFloat = 70
        }
    }
    /// The conversation items' values, from assets/tokens.css (the conversation pane's scope).
    /// Used only inside the conversation thread.
    enum Item {
        /// --cv-narration-ink: an item's label.
        static let label = Color(hex: 0xc4c4c4)
        /// --cv-system-ink: an item's preview and ending, and the thread's status lines.
        static let system = Color(hex: 0x8f8f8f)
        /// --cv-system-action-ink: a text action on a status line ("Try again").
        static let action = Color(hex: 0xd0d0d0)
        /// --cv-t3 in the pane: icons and the words inside an open card.
        static let quiet = Color(hex: 0xb0b0b0)
        /// --cv-ink: the label of a row being pressed.
        static let ink = Color(hex: 0xececec)
        /// --cv-accent in the pane: what needs the person.
        static let accent = Color(hex: 0xbccbf0)
        /// --cv-failure-ink: the one red dot of a failure.
        static let failure = Color(hex: 0xff8f85)
        /// --cv-danger in the pane: a failed turn's words.
        static let danger = Color(hex: 0xf08a7e)
        /// --cv-well: an open card and a code block.
        static let well = Color(hex: 0x191919)
        /// --cv-control: a pressed row, a nested open step.
        static let control = Color(hex: 0x2a2a2a)
        /// --cv-spinner-track and the ring's turning arc.
        static let ringTrack = Color(hex: 0x4a4a4a)
        static let ringHead = Color(hex: 0xd9d9d9)
        /// --cv-type-control, --cv-type-caption, --cv-type-meta, --cv-type-output.
        static let labelSize: CGFloat = 12.5
        static let captionSize: CGFloat = 12
        static let metaSize: CGFloat = 13
        static let outputSize: CGFloat = 12
        static let codeSize: CGFloat = 12.5
        static let rowHeight: CGFloat = 32
        static let nestedRowHeight: CGFloat = 28
        static let slot: CGFloat = 16
        static let ring: CGFloat = 12
        static let radius: CGFloat = 12
        static let innerRadius: CGFloat = 8
        /// --cv-dur-expand with --cv-ease-out.
        static let expandSeconds = 0.22
        static let expand = Animation.timingCurve(0.2, 0.7, 0.3, 1, duration: expandSeconds)
        static let fast = Animation.timingCurve(0.2, 0.7, 0.3, 1, duration: 0.12)
    }
    static let inlineArtifactMediaHeight: CGFloat = 320
    enum Space { static let xs: CGFloat = 4; static let sm: CGFloat = 8; static let md: CGFloat = 12; static let lg: CGFloat = 16; static let xl: CGFloat = 24; static let xxl: CGFloat = 32; static let hero: CGFloat = 48 }
    enum Radius { static let sm: CGFloat = 4; static let md: CGFloat = 8; static let lg: CGFloat = 12 }
    enum TypeScale {
        static let caption = Font.caption2
        static let small = Font.footnote
        static let body = Font.body
        static let heading = Font.title3.weight(.semibold)
        static let title = Font.largeTitle.weight(.semibold)

        // Web role weights; keep the native sizes and Dynamic Type curves.
        // TicketRoute / ManagerHeader: 600. Review title and empty state: 500.
        static let detailTitle = Font.title.weight(.semibold)
        static let captureTitle = Font.title3.weight(.medium)
        static let itemTitle = Font.body.weight(.medium)
        static let primaryAction = Font.body.weight(.semibold)
        static let sectionLabel = Font.footnote.weight(.semibold)
        static let reviewEyebrow = Font.caption2.weight(.semibold)
        static let latestAction = Font.footnote.weight(.semibold)
        static let artifactTitle = Font.subheadline
        static let artifactLink = Font.subheadline.weight(.semibold)
        static let configurationHeading = Font.title3.weight(.medium)
        static let allowanceLabel = Font.body.weight(.medium)
        static let allowanceValue = Font.body.weight(.semibold)
        // Markdown headings share one size; the level sets the weight: h2/h3 600, others 700.
        static func markdownHeadingWeight(_ level: Int) -> Font.Weight {
            level == 2 || level == 3 ? .semibold : .bold
        }

        enum SectionRole {
            case navigation, configuration, monitor, usage, notification
            var weight: Font.Weight {
                switch self {
                case .navigation, .monitor: .regular
                case .configuration, .usage, .notification: .medium
                }
            }
        }

        enum NavigationTitleRole {
            case page, usage
            var weight: UIFont.Weight {
                switch self {
                case .page: .medium // VPS and configuration headings: 500.
                case .usage: .semibold // UsageHeader h1: 600.
                }
            }
        }
    }
    enum Spinner {
        static let stroke: CGFloat = 2
        static let trackOpacity = 0.3
        static let compact: CGFloat = 14
        static let small: CGFloat = 16
        static let regular: CGFloat = 20
    }
    enum Motion {
        static let loopSpin = 0.9
        static let exit = 0.12
        static let fast = 0.09
        static let base = 0.15
        static let slow = 0.24
        static let enter = 0.32
        static let fade = Animation.timingCurve(0.2, 0.7, 0.3, 1, duration: base)
        static let entrance = Animation.timingCurve(0.2, 0.7, 0.3, 1, duration: enter)
        static let disclosure = Animation.smooth(duration: slow, extraBounce: 0)
    }
}

extension Color {
    init(hex: UInt32) { self.init(.sRGB, red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1) }
}

struct PanelsScreen: ViewModifier {
    func body(content: Content) -> some View {
        content.scrollContentBackground(.hidden)
            .textCase(nil)
            .background(PanelsTheme.surface)
            .foregroundStyle(PanelsTheme.text)
    }
}
extension View { func panelsScreen() -> some View { modifier(PanelsScreen()) } }

/// Preserve the approved default size while following the user's text size.
private struct PanelsScaledFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight

    init(size: CGFloat, relativeTo style: Font.TextStyle, weight: Font.Weight) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
        self.weight = weight
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight))
    }
}

extension View {
    func panelsScaledFont(size: CGFloat, relativeTo style: Font.TextStyle = .body, weight: Font.Weight = .regular) -> some View {
        modifier(PanelsScaledFont(size: size, relativeTo: style, weight: weight))
    }

}

/// Set fonts on the owning navigation item, so pushing or popping another page
/// restores that page's own typography. Native title size, position and collapse stay native.
private struct PanelsNavigationTypography: UIViewControllerRepresentable {
    let role: PanelsTheme.TypeScale.NavigationTitleRole
    let title: String

    func makeUIViewController(context: Context) -> Controller { Controller(role: role, title: title) }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.role = role
        controller.titleText = title
        controller.applyFonts()
    }

    final class Controller: UIViewController {
        var role: PanelsTheme.TypeScale.NavigationTitleRole
        var titleText: String
        private var titleSelectionVisible = false
        init(role: PanelsTheme.TypeScale.NavigationTitleRole, title: String) {
            self.role = role
            self.titleText = title
            super.init(nibName: nil, bundle: nil)
            registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (controller: Controller, _: UITraitCollection) in
                controller.applyFonts()
            }
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func loadView() { view = UIView(); view.isUserInteractionEnabled = false }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            titleSelectionVisible = true
            applyFonts()
        }
        override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); applyFonts() }
        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            titleSelectionVisible = false
            if let bar = navigationController?.navigationBar { PanelsSelectableText.removeTitleSelections(from: bar) }
        }
        override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); installTitleCopy() }
        override func didMove(toParent parent: UIViewController?) { super.didMove(toParent: parent); applyFonts() }

        private func installTitleCopy() {
            guard titleSelectionVisible, let bar = navigationController?.navigationBar else { return }
            PanelsSelectableText.refreshTitleSelections(in: bar)
            func visit(_ view: UIView) {
                if let label = view as? UILabel, label.text == titleText, !titleText.isEmpty {
                    PanelsSelectableText.install(on: label, in: bar)
                }
                view.subviews.forEach(visit)
            }
            visit(bar)
        }

        func applyFonts() {
            var owner: UIViewController = self
            while let parent = owner.parent, !(parent is UINavigationController) { owner = parent }
            guard let bar = owner.navigationController?.navigationBar else { return }
            func appearance(_ original: UINavigationBarAppearance) -> UINavigationBarAppearance {
                let copy = original.copy() as! UINavigationBarAppearance
                func font(_ style: UIFont.TextStyle) -> UIFont {
                    let base = UIFont.preferredFont(forTextStyle: style, compatibleWith: traitCollection)
                    return UIFont.systemFont(ofSize: base.pointSize, weight: role.weight)
                }
                copy.titleTextAttributes[.font] = font(.headline)
                copy.largeTitleTextAttributes[.font] = font(.largeTitle)
                return copy
            }
            let item = owner.navigationItem
            item.standardAppearance = appearance(bar.standardAppearance)
            item.scrollEdgeAppearance = appearance(bar.scrollEdgeAppearance ?? bar.standardAppearance)
            item.compactAppearance = appearance(bar.compactAppearance ?? bar.standardAppearance)
            item.compactScrollEdgeAppearance = appearance(bar.compactScrollEdgeAppearance ?? bar.standardAppearance)
            installTitleCopy()
        }
    }
}

extension View {
    func panelsProjectLabel() -> some View {
        panelsScaledFont(size: 13, weight: .medium)
    }

    func panelsSectionHeading(_ role: PanelsTheme.TypeScale.SectionRole) -> some View {
        fontWeight(role.weight)
    }

    func panelsNavigationTitle(_ title: String, role: PanelsTheme.TypeScale.NavigationTitleRole = .page) -> some View {
        navigationTitle(title).background(PanelsNavigationTypography(role: role, title: title))
    }
}

// Page kit matches assets/tokens.css and charts/lib/{motion-tokens,chart-motion}.
extension PanelsTheme {
    enum PageKit {
        static let attention = Color(hex: 0xd4ab6c)
        static let faint = Color(hex: 0xa6a6a6)
        static let recessed = Color(hex: 0x0d0d0d)
        static let surface = Color(hex: 0x1a1a1a)
        static let raised = Color(hex: 0x252525)
        static let mutedSurface = Color(hex: 0x212121)
        static let border = Color.white.opacity(0.055)
        static let grid = Color.white.opacity(0.047)
        static let reference = Color(hex: 0x777777)
        static let range = Color(hex: 0x232323)
        static let selectedRange = Color(hex: 0x191919)
        static let meter = Color(hex: 0x2a2a2a)
        static let budget = Color(hex: 0x424242)
        static let remaining = Color(hex: 0x676767)
        static let chartPrimary = Color(hex: 0x0064bb)
        static let chartGood = Color(hex: 0x248346)
        static let chartBad = Color(hex: 0xad2d27)
        static let chartAttention = Color(hex: 0xaf7402)
        static let seriesNames = ["blue", "orange", "teal", "plum", "ochre", "violet", "green", "red", "sky", "magenta"]
        static let palette = [chartPrimary, Color(hex: 0xc66828), Color(hex: 0x1c9987), Color(hex: 0x9e1d50), Color(hex: 0x8a6700), Color(hex: 0x965cc8), Color(hex: 0x5a9831), chartBad, Color(hex: 0x438cbf), Color(hex: 0x872c8a)]
        /// The project colours, numbered 1 to 16 by the server (`--seam-project-N` in tokens.css).
        /// A chart split by project paints each project's series in its own colour.
        /// Copies of the server's one list (PROJECT_COLOUR_VALUES in server/projects/logic/index.ts),
        /// checked by web/tests/project-colours.test.ts.
        static let projectColours = [0xe0266f, 0xc8102e, 0xff5a1f, 0x0f8a4b, 0x0098c8, 0x1f46e0, 0x6b2bd9, 0x72ad04,
                                     0xbb12bc, 0xf075aa, 0x75caf2, 0x911b6a, 0xac89e8, 0xb64e10, 0x3932a0, 0x26652b].map { Color(hex: UInt32($0)) }
        /// A series in a chart split by project whose code is no project's id.
        static let unmatchedProject = Color(hex: 0x6f6f6f)
        /// A series colour by name: a palette hue, or `project-N` / `project-unmatched` for a chart split by project.
        static func seriesColor(_ name: String?, index: Int, composed: Bool = false, active: Bool = false) -> Color {
            if let name, name.hasPrefix("project-") {
                guard let number = Int(name.dropFirst("project-".count)), number > 0 else { return unmatchedProject }
                return projectColours[(number - 1) % projectColours.count]
            }
            let hue = name == "blue-muted" ? "orange" : name == "blue-dark" ? "teal" : name
            let slot = hue.flatMap { seriesNames.firstIndex(of: $0) } ?? index % palette.count
            return palette[slot]
        }
        static func chartTone(_ name: String) -> Color {
            switch name { case "good": chartGood; case "bad": chartBad; case "attention": chartAttention; case "info": chartPrimary; default: PanelsTheme.muted }
        }
        static let reading: CGFloat = 40
        static let compactReading: CGFloat = 32
        static let completionReading: CGFloat = 36
        static let plotHeight: CGFloat = 176
        static let cardRadius: CGFloat = 24
        static let panelRadius: CGFloat = 28
        static let ringWidth: CGFloat = 12
        static let activeRingWidth: CGFloat = 16
        static let ringSize: CGFloat = 200
        static let barDuration = 0.6
        static let gaugeReveal = 0.768
        static let lineReveal = 0.84
        static let standardDuration = 0.24
        static let instantDuration = 0.12
        static let checkedHold = 0.72
        static let itemCollapse = 0.28
        static let panelCollapse = 0.26
        static let bodyCollapse = 0.32
        static let completedCollapse = 0.24
        static let summaryEnterDuration = 0.22
        static let headingExitDuration = 0.15
        static let countExitDuration = 0.14
        static let chevronDuration = 0.15
        static let smoothDuration = 0.4
        static let pressDuration = 0.11
        static let tickDelay = 0.05
        static let tickDuration = 0.15
        /// Motion's `visualDuration` springs, written as the stiffness and damping Motion derives
        /// from them (`motion-dom` spring generator): root = 2π / (visualDuration × 1.2).
        static func visualSpring(_ visualDuration: Double, bounce: Double = 0) -> Animation {
            let root = 2 * Double.pi / (visualDuration * 1.2)
            return .interpolatingSpring(mass: 1, stiffness: root * root, damping: 2 * (1 - bounce) * root)
        }
        static let snappy = visualSpring(0.26)
        static let smooth = visualSpring(smoothDuration)
        static let morph = visualSpring(0.42)
        /// A gauge's first fill: the smooth spring stretched to the reveal duration.
        static let gaugeRevealSpring = visualSpring(gaugeReveal)
        static let disclosure = Animation.interpolatingSpring(mass: 1, stiffness: 280, damping: 34)
        static let standard = Animation.timingCurve(0.22, 1, 0.36, 1, duration: standardDuration)
        /// Motion's tween default when a transition names only a duration.
        static func easeInOut(_ duration: Double) -> Animation { .timingCurve(0.42, 0, 0.58, 1, duration: duration) }
        static func standardEase(_ duration: Double) -> Animation { .timingCurve(0.22, 1, 0.36, 1, duration: duration) }
        static func enter(_ duration: Double) -> Animation { .timingCurve(0.16, 1, 0.3, 1, duration: duration) }
        /// The app curve in assets/tokens.css (`--motion-ease`).
        static func appEase(_ duration: Double) -> Animation { .timingCurve(0.2, 0.7, 0.3, 1, duration: duration) }
        /// Svelte's `cubicOut`, used by the checklist's grow and fly transitions.
        static func cubicOut(_ duration: Double) -> Animation { Animation(PageCubicOut(duration: duration)) }
        /// Chart.js `easeInOutCubic`, the read-only bar chart's 0.6 s update.
        static let bars = Animation(PageCubicInOut(duration: barDuration))
        static let reveal = Animation.timingCurve(0.65, 0, 0.35, 1, duration: lineReveal)
        static func tone(_ name: String) -> Color {
            switch name { case "good": PanelsTheme.success; case "bad": PanelsTheme.error; case "attention": attention; case "info": PanelsTheme.accent; default: PanelsTheme.muted }
        }
    }
}
