import SwiftUI
import UIKit

/// Mirrors assets/tokens.css. Typography uses Dynamic Type. Only the sidebar frame bounces.
extension PanelsTheme {
    static let surface = Color(dark: 0x151515, light: 0xfaf9f6)
    static let composer = Color(dark: 0x151515, light: 0xffffff)
    static let bubble = Color(dark: 0x1c1c1c, light: 0xedeae2)
    static let progressTrack = Color(dark: 0x1c1c1c, light: 0xd5d1c6)
    static let chartShadow = Color(dark: Color(hex: 0x0a0908).opacity(0.45), light: lift.opacity(0.10))

    static func providerColor(_ hex: UInt32) -> Color {
        hex == 0xe6e6e6 || hex == 0xffffff ? Color(dark: Color(hex: hex), light: Color(hex: 0x1f1e1c)) : Color(hex: hex)
    }
    static let raised = Color(dark: 0x1c1c1c, light: 0xffffff)
    static let recessed = Color(dark: 0x111111, light: 0xf0eee7)
    static let strong = Color(dark: 0xf2f2f2, light: 0x1f1e1c)
    static let text = Color(dark: 0xd8d8d8, light: 0x34322e)
    static let muted = Color(dark: 0xbfbfbf, light: 0x625e57)
    static let faint = Color(dark: 0x8e8e8e, light: 0x716c64)
    static let accentSurface = Color(dark: 0x222a38, light: 0xe3e8f3)
    static let accentText = Color(dark: 0xdce6f8, light: 0x2b4177)
    static let success = Color(dark: 0x7fa564, light: 0x4f7d34)
    static let error = Color(dark: 0xd85d5d, light: 0xb2483f)
    static let border = PanelsTheme.lift.opacity(0.10)
    /// The conversation items' values, from assets/tokens.css (the conversation pane's scope).
    /// Used only inside the conversation thread.
    enum Item {
        /// --cv-narration-ink: an item's label.
        static let label = Color(dark: 0xc4c4c4, light: 0x55514a)
        /// --cv-system-ink: an item's preview and ending, and the thread's status lines.
        static let system = Color(dark: 0x8f8f8f, light: 0x716c64)
        /// --cv-system-action-ink: a text action on a status line ("Try again").
        static let action = Color(dark: 0xd0d0d0, light: 0x34322e)
        /// --cv-t3 in the pane: icons and the words inside an open card.
        static let quiet = Color(dark: 0xb0b0b0, light: 0x625e57)
        /// --cv-ink: the label of a row being pressed.
        static let ink = Color(dark: 0xececec, light: 0x1f1e1c)
        /// --cv-accent in the pane: what needs the person.
        static let accent = Color(dark: 0xbccbf0, light: 0x3d5a9e)
        /// --cv-failure-ink: the one red dot of a failure.
        static let failure = Color(dark: 0xff8f85, light: 0xb8382c)
        /// --cv-danger in the pane: a failed turn's words.
        static let danger = Color(dark: 0xf08a7e, light: 0xb2483f)
        /// --cv-well: an open card and a code block.
        static let well = Color(dark: 0x191919, light: 0xf2f0ea)
        /// --cv-control: a pressed row, a nested open step.
        static let control = Color(dark: 0x2a2a2a, light: 0xebe8e0)
        /// --cv-spinner-track and the ring's turning arc.
        static let ringTrack = Color(dark: 0x4a4a4a, light: 0xd5d1c6)
        static let ringHead = Color(dark: 0xd9d9d9, light: 0x2a2825)
        static let keyText = Color(dark: 0xd9d9d9, light: 0x34322e)
        static let keyWell = Color(dark: 0x121212, light: 0xffffff)
        static let primaryInk = Color(dark: 0x141414, light: 0xfaf9f6)
        static let primaryFill = Color(dark: 0xededed, light: 0x1f1e1c)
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
    }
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
        static let attention = Color(dark: 0xd4ab6c, light: 0x9a6410)
        static let faint = Color(dark: 0xa6a6a6, light: 0x716c64)
        static let recessed = Color(dark: 0x0d0d0d, light: 0xf0eee7)
        static let surface = Web.surface2
        static let raised = Color(dark: 0x252525, light: 0xebe8e0)
        static let mutedSurface = Color(dark: 0x212121, light: 0xf3f1eb)
        static let border = PanelsTheme.lift.opacity(0.055)
        static let grid = PanelsTheme.lift.opacity(0.047)
        static let reference = Color(dark: 0x777777, light: 0x8a857b)
        static let range = Color(dark: 0x232323, light: 0xe6e3da)
        static let selectedRange = Color(dark: 0x191919, light: 0xfaf9f6)
        static let meter = Color(dark: 0x2a2a2a, light: 0xe6e3da)
        static let budget = Color(dark: 0x424242, light: 0xd5d1c6)
        static let remaining = Color(dark: 0x676767, light: 0xaea89c)
        static let chartPrimary = Color(hex: 0x0064bb)
        static let chartGood = Color(hex: 0x248346)
        static let chartBad = Color(hex: 0xad2d27)
        static let chartAttention = Color(hex: 0xaf7402)
        static let seriesNames = ["blue", "orange", "teal", "plum", "ochre", "violet", "green", "red", "sky", "magenta"]
        static let palette = [chartPrimary, Color(hex: 0xc66828), Color(hex: 0x1c9987), Color(hex: 0x9e1d50), Color(hex: 0x8a6700), Color(hex: 0x965cc8), Color(hex: 0x5a9831), chartBad, Color(hex: 0x438cbf), Color(hex: 0x872c8a)]
        static let avatarColours = AvatarPalette.avatarColours
        static let paperColours = avatarColours.map(\.onPaper)
        /// A series colour by name, or by its place in the palette when it has none. The palette repeats after ten.
        static func seriesColor(_ name: String?, index: Int, composed: Bool = false, active: Bool = false) -> Color {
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
        static let checkedHold = 0.72
        static let tickDelay = 0.05
        static func tone(_ name: String) -> Color {
            switch name { case "good": PanelsTheme.success; case "bad": PanelsTheme.error; case "attention": attention; case "info": PanelsTheme.accent; default: PanelsTheme.muted }
        }
    }
}

extension PanelsTheme.Web {
    static let raised = Color(dark: 0x242424, light: 0xffffff)
    static let recessed = Color(dark: 0x0e0e0e, light: 0xf0eee7)
    static let rail = Color(dark: 0x1b1b1b, light: 0xf3f1eb)
    static let selected = Color(dark: 0x353535, light: 0xe2ded4)
    static let hover = Color(dark: 0x272727, light: 0xebe8e0)
    static let faint = Color(dark: 0x626262, light: 0xa29d93)
    static let sidebarShade = Color(dark: .black.opacity(0.55), light: Color(hex: 0x28221a).opacity(0.28))
    static let sidebarShadow = Color(dark: .black.opacity(0.65), light: Color(hex: 0x282014).opacity(0.10))
    static let railRow = Color(dark: 0x949494, light: 0x6f6a62)
    static let code = PanelsTheme.lift.opacity(0.03)
    /// The page card wash for proposals and questions.
    static let cardFill = PanelsTheme.lift.opacity(0.045)
    /// The summary screen's second line.
    static let heroMuted = Color(dark: 0x8a8a93, light: 0x716c64)
    static let success = PanelsTheme.success
    static let attention = PanelsTheme.PageKit.attention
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
        static let inset: CGFloat = 8
        static let gap: CGFloat = 8
        static let padding: CGFloat = 4
        static let textInset: CGFloat = 10
        static let titleSize: CGFloat = 18
        static let titleLine: CGFloat = 24
        static let pressWash = PanelsTheme.lift.opacity(0.06)
    }
}
