import SwiftUI

/// The slide-over Sidebar: Chief and the active Managers, then the bottom row as on the
/// desktop: the Review card, and a card with Settled, Usage and Settings. Settled and Usage
/// each open their own card above the row; Settings opens the Settings page. Cards carry no
/// ticket rows.
struct SidebarView: View {
    let width: CGFloat
    let current: AppDestination
    let reviewBadge: Int
    let select: (AppDestination) -> Void
    /// Opens the Settings page itself.
    let openSettings: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var avatars: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }
    /// The card open above the bottom row, one at a time.
    @State private var drawer: SidebarDrawer?
    /// What the box holds: the open card, or the one closing, so it closes with its content.
    @State private var shown: SidebarDrawer?
    /// The shown card's own height, and the box's, which moves to it as the desktop's does.
    @State private var cardHeight: CGFloat = 0
    @State private var boxHeight: CGFloat = 0
    /// Counts closes, so only the latest close empties the box when it ends.
    @State private var closes = 0
    @State private var settledBusy: String?
    @State private var settledError: String?
    /// How far the list runs past its bottom edge, which sets the depth of its fade.
    @State private var listBelow: CGFloat = 0
    @State private var panelHeight: CGFloat = 0

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: PanelsTheme.Web.Rail.gap) {
                    card("sidebar-chief", owner: .chief, title: store.chief?.label ?? "Chief of Staff",
                         signal: store.chiefSignal, destination: .chief)
                    ForEach(store.managers) { manager in
                        card("sidebar-manager-\(manager.id)", owner: .manager(manager.id), title: manager.title,
                             signal: manager.conversationSignal, destination: .manager(manager.id))
                    }
                }.padding(.horizontal, PanelsTheme.Web.Rail.inset).padding(.vertical, PanelsTheme.Web.Rail.gap)
            }
            .scrollIndicators(.hidden)
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
            } action: { _, below in listBelow = max(0, below) }
            // No line: the list dissolves into the row while more of it is below, over the
            // last stretch of travel, as on the desktop. A list that fits shows no fade.
            .mask {
                let depth = min(listBelow, SidebarBottomMetrics.fade)
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: depth)
                }
            }
            VStack(spacing: 0) {
                // As on the desktop, the card opens upward from the row: the full-width box grows
                // to the card's height, the card rises out from behind the row's top edge with
                // it, and the list above gives it room. Nothing fades or grows sideways.
                VStack(spacing: 0) {
                    if let shown {
                        drawerCard(shown).padding(.bottom, PanelsTheme.Web.Rail.gap)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
                .frame(maxWidth: .infinity, minHeight: boxHeight, maxHeight: boxHeight, alignment: .top)
                .clipped()
                .allowsHitTesting(drawer != nil)
                .accessibilityHidden(drawer == nil)
                bottomRow
            }
            .padding(.horizontal, PanelsTheme.Web.Rail.inset).padding(.top, PanelsTheme.Web.Rail.gap)
        }
        .background(PanelsTheme.Web.surface)
        .foregroundStyle(PanelsTheme.Web.text)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
        .resourceDemand(avatars)
        // A card's content can change its height while it is open, as rows arrive or one card
        // replaces another; the box follows with the same motion.
        .onChange(of: cardHeight) { _, height in
            guard drawer != nil else { return }
            withAnimation(reduceMotion ? nil : PanelsSpring.frame.animation) { boxHeight = height }
        }
        .onChange(of: drawer == .settled, initial: true) { _, open in
            store.setNavigationDemand("sidebar.settled", open ? [ViewWindowRequest(section: "settled", limit: NavigationScope.maximumWindowRows)] : nil)
        }
        .onDisappear { store.setNavigationDemand("sidebar.settled", nil) }
        .onChange(of: store.baseURL) { _, _ in drawer = nil; shown = nil; boxHeight = 0; settledError = nil }
    }

    private func card(_ identifier: String, owner: AvatarOwner, title: String, signal: ConversationSignal?,
                      destination: AppDestination) -> some View {
        let selected = current == destination
        let look = AvatarDrafts.shared.shown(owner, in: avatars.value)
        return SidebarChoice(copy: title, usesNativeHold: true, action: { select(destination) }) {
            Text(title)
        }
        .buttonStyle(SidebarPortraitStyle(width: width, title: title, look: look, signal: signal))
        .accessibilityLabel(title)
        .accessibilityValue(signal?.spokenState ?? "")
        .accessibilityIdentifier(identifier)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// A card's content stops at about half the Sidebar and scrolls past it.
    private var cardContentLimit: CGFloat { max(160, panelHeight / 2 - 30) }

    /// The same icon closes its card; another icon puts its card in the box at once, and the
    /// box moves to its height. The card measures itself before the box opens to it.
    private func toggle(_ next: SidebarDrawer) {
        if drawer == next {
            drawer = nil
            closes += 1
            let close = closes
            withAnimation(reduceMotion ? nil : PanelsSpring.frame.animation, completionCriteria: .logicallyComplete) {
                boxHeight = 0
            } completion: { if drawer == nil, closes == close { shown = nil } }
        } else {
            drawer = next
            // A card still in the box, open or closing, keeps its height until the new card
            // measures itself, so the box heads back to it; a new height then moves it on.
            if shown != nil {
                withAnimation(reduceMotion ? nil : PanelsSpring.frame.animation) { boxHeight = cardHeight }
            }
            shown = next
        }
    }

    // MARK: The bottom row

    private var bottomRow: some View {
        HStack(spacing: PanelsTheme.Web.Rail.gap) {
            reviewCard
            HStack(spacing: 0) {
                placeButton(.settled, label: "Settled", identifier: "sidebar-settled") { Image(systemName: "archivebox") }
                // No system symbol has the desktop's thin bars, so Usage draws them.
                placeButton(.usage, label: "Usage", identifier: "sidebar-usage") { UsageBarsGlyph().frame(width: 22, height: 22) }
                // Settings is a place, not a card: it opens the Settings page, as Review does.
                Button { openSettings() } label: { Image(systemName: "slider.horizontal.3").font(.system(size: 17)) }
                    .buttonStyle(SidebarPlaceStyle(open: current == .settings))
                    .accessibilityLabel("Settings")
                    .accessibilityIdentifier("sidebar-settings")
                    .accessibilityAddTraits(current == .settings ? .isSelected : [])
            }
            .background(PanelsTheme.Web.rail, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
        }
        .padding(.bottom, PanelsTheme.Web.Rail.gap)
    }

    /// Review: the whole card is the button. It reads as the Review page does, "341 to
    /// review", or "All clear". When the words no longer fit, the count and the icon stay.
    private var reviewCard: some View {
        let onReview = current == .review
        let icon = Image(systemName: "tray").font(.system(size: 17))
            .foregroundStyle(onReview ? PanelsTheme.Web.secondary : PanelsTheme.Web.tertiary)
        let count = Text(String(reviewBadge)).panelsScaledFont(size: 17, weight: .semibold).monospacedDigit()
            .foregroundStyle(PanelsTheme.Web.accent)
        let words = Text(reviewBadge > 0 ? "to review" : "All clear")
            .foregroundStyle(onReview ? PanelsTheme.Web.strong : PanelsTheme.Web.secondary)
        return Button { select(.review) } label: {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    if reviewBadge > 0 { count }
                    words
                    Spacer(minLength: 8)
                    icon
                }
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    if reviewBadge > 0 { count }
                    icon
                    Spacer(minLength: 0)
                }
            }
            .panelsScaledFont(size: PanelsTheme.Web.rowSize, weight: .medium).lineLimit(1)
            .padding(.leading, 14).padding(.trailing, 13)
            .frame(maxWidth: .infinity, minHeight: SidebarBottomMetrics.row)
            .contentShape(Rectangle())
        }
        .buttonStyle(SidebarCardStyle())
        .accessibilityLabel(reviewBadge > 0 ? "Review, \(reviewBadge) to review" : "Review, all clear")
        .accessibilityIdentifier("sidebar-review")
        .accessibilityAddTraits(onReview ? .isSelected : [])
    }

    private func placeButton<Glyph: View>(_ kind: SidebarDrawer, label: String, identifier: String,
                                          @ViewBuilder glyph: () -> Glyph) -> some View {
        Button { toggle(kind) } label: { glyph().font(.system(size: 17)) }
            .buttonStyle(SidebarPlaceStyle(open: drawer == kind))
            .accessibilityLabel(label)
            .accessibilityValue(drawer == kind ? "Expanded" : "Collapsed")
            .accessibilityIdentifier(identifier)
    }

    // MARK: The card above the row

    private func drawerCard(_ kind: SidebarDrawer) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            switch kind {
            case .settled:
                drawerHeading("Settled") {
                    if let count = store.counts?.settled { Text(String(count)).monospacedDigit() }
                }
                ScrollView { settledRows }
                    .frame(maxHeight: cardContentLimit).fixedSize(horizontal: false, vertical: true)
                    .scrollBounceBehavior(.basedOnSize)
            case .usage:
                SidebarUsageCard(contentLimit: cardContentLimit)
            }
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PanelsTheme.Web.rail, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
    }

    private var settledRows: some View {
        VStack(spacing: 0) {
            ForEach(store.workspaceSettled) { settledRow($0) }
            if store.workspaceSettled.isEmpty, store.counts?.settled == 0 {
                Text("Nothing is settled.").panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
                    .padding(.horizontal, PanelsTheme.Web.Rail.textInset).frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            }
            if let settledError {
                Text(settledError).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
                    .padding(.horizontal, PanelsTheme.Web.Rail.textInset)
            }
        }
    }

    private func settledRow(_ manager: ManagerSummary) -> some View {
        HStack(spacing: 8) {
            SidebarChoice(copy: manager.title) { select(.manager(manager.id)) } label: {
                HStack {
                    FeltAvatarView(owner: .manager(manager.id), size: 32, role: .settled)
                    Text(manager.title).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    ConversationSignalMark(signal: manager.conversationSignal)
                }.contentShape(Rectangle())
            }.buttonStyle(SidebarButtonStyle(resting: manager.conversationSignal?.messageForOwner == true ? PanelsTheme.Web.strong : PanelsTheme.Web.railRow))
                .conversationAccessibility(label: manager.title, signal: manager.conversationSignal)
            // A phone has no hover, so Reopen stays in sight on every row.
            Button("Reopen") { reopen(manager.id) }
                .panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
                .disabled(settledBusy != nil).accessibilityLabel("Reopen \(manager.title)")
        }.panelsScaledFont(size: PanelsTheme.Web.rowSize)
            .padding(.horizontal, PanelsTheme.Web.Rail.textInset)
            .frame(minHeight: 44)
    }

    private func drawerHeading<Trailing: View>(_ title: String, @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack {
            Text(title)
            Spacer()
            trailing()
        }
        .panelsScaledFont(size: PanelsTheme.Web.smallSize, weight: .medium).foregroundStyle(PanelsTheme.Web.tertiary)
        .padding(.horizontal, PanelsTheme.Web.Rail.textInset).frame(minHeight: 30)
    }

    private func reopen(_ id: String) {
        guard settledBusy == nil else { return }
        settledBusy = id; settledError = nil
        Task {
            defer { settledBusy = nil }
            do {
                try await store.client.setManagerSettled(id, settled: false)
                Haptics.play(.success); await store.refresh()
            } catch { Haptics.play(.error); settledError = error.localizedDescription }
        }
    }
}

/// The card that the bottom row's icons open above it.
enum SidebarDrawer: Equatable { case settled, usage }

/// The desktop's Usage icon: three thin bars over a base line, on its 24-unit grid.
private struct UsageBarsGlyph: View {
    var body: some View {
        Canvas { context, size in
            let unit = size.width / 24
            var path = Path()
            let lines: [(CGPoint, CGPoint)] = [
                (CGPoint(x: 4.5, y: 19.25), CGPoint(x: 19.5, y: 19.25)),
                (CGPoint(x: 7.5, y: 15.5), CGPoint(x: 7.5, y: 12)),
                (CGPoint(x: 12, y: 15.5), CGPoint(x: 12, y: 6.5)),
                (CGPoint(x: 16.5, y: 15.5), CGPoint(x: 16.5, y: 9.75))
            ]
            for (start, end) in lines {
                path.move(to: CGPoint(x: start.x * unit, y: start.y * unit))
                path.addLine(to: CGPoint(x: end.x * unit, y: end.y * unit))
            }
            context.stroke(path, with: .foreground, style: StrokeStyle(lineWidth: 1.6 * unit, lineCap: .round))
        }
        .accessibilityHidden(true)
    }
}

private enum SidebarBottomMetrics {
    /// The row's height, as on the desktop.
    static let row: CGFloat = 44
    /// How deep the list's fade grows over its last stretch of travel.
    static let fade: CGFloat = 24
}

/// Usage in the card above the row, as the desktop's card shows it: each account by its mark,
/// provider and email, a failure on its own line, then its limits, the model's own under the
/// model's heading. Each limit is one line: its name, a bar of what is left, and the time
/// until it resets. The one refresh sits in the heading. It reads the same server reading as
/// the Usage page, only while it is open.
private struct SidebarUsageCard: View {
    let contentLimit: CGFloat
    @Environment(AppStore.self) private var store
    @State private var refreshing = false
    @State private var refreshError: String?
    /// Each press asks for one refresh. The refresh runs in the card's task, so it ends with the card.
    @State private var refreshRequest = 0
    @Environment(\.displayScale) private var displayScale
    private var resource: ResourceHandle<UsageAccounts> { store.resources.handle(UsageResources.accounts) }
    private var busy: Bool { refreshing || resource.value?.refresh.running == true }

    var body: some View {
        let now = Date.now
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Usage")
                Spacer()
                Button { Haptics.play(.press); refreshRequest += 1 } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 15))
                        .symbolEffect(.rotate, isActive: busy)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(SidebarButtonStyle(resting: PanelsTheme.Web.secondary))
                .disabled(busy)
                .accessibilityLabel("Refresh usage")
                .accessibilityIdentifier("sidebar-usage-refresh")
            }
            .panelsScaledFont(size: PanelsTheme.Web.smallSize, weight: .medium).foregroundStyle(PanelsTheme.Web.tertiary)
            .padding(.leading, PanelsTheme.Web.Rail.textInset).frame(height: 36)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let refreshError { note(refreshError) }
                    if let accounts = resource.value {
                        ForEach(Array(accounts.accounts.enumerated()), id: \.element.id) { index, account in
                            // The desktop's hairline between accounts runs the card's inner width.
                            if index > 0 {
                                Rectangle().fill(PanelsTheme.Web.border).frame(height: 1 / displayScale)
                                    .padding(.horizontal, -PanelsTheme.Web.Rail.textInset).padding(.vertical, PanelsTheme.Space.sm)
                            }
                            // The driver's colour, as the desktop's card takes it; a source no driver
                            // names takes the desktop's neutral grey.
                            SidebarUsageAccount(account: account, backend: store.backendLabel(account.backendKey),
                                                color: PanelsTheme.providerColor(UsagePresentation.hexColor(store.drivers?.driver(account.backendKey)?.accentColor) ?? 0xa1a1aa),
                                                now: now)
                        }
                        if accounts.accounts.isEmpty { note("No account reports limits yet.") }
                    } else if resource.error != nil {
                        note("Could not read limits.")
                    } else {
                        note("Reading limits…")
                    }
                }
                .padding(.horizontal, PanelsTheme.Web.Rail.textInset).padding(.bottom, PanelsTheme.Space.sm)
            }
            .frame(maxHeight: contentLimit).fixedSize(horizontal: false, vertical: true)
            .scrollBounceBehavior(.basedOnSize)
        }
        .resourceDemand(resource)
        .task(id: refreshRequest) { if refreshRequest > 0 { await refresh() } }
    }

    private func note(_ text: String) -> some View {
        Text(text).panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
    }

    /// The one refresh, as on the Usage page: it answers as the run starts, and each account
    /// then settles as its machines answer.
    @MainActor private func refresh() async {
        guard !busy else { return }
        refreshing = true
        defer { refreshing = false }
        let client = store.client
        var failure: String?
        do { try await client.refreshUsageAccounts() } catch { failure = ServerReadFailure.note(error) }
        guard store.baseURL == client.baseURL else { return }
        store.resources.invalidate([resource.key])
        await resource.refresh()
        guard store.baseURL == client.baseURL, !Task.isCancelled else { return }
        refreshError = failure ?? resource.error
    }
}

/// One account in the Sidebar's Usage card, laid out as the desktop's.
private struct SidebarUsageAccount: View {
    let account: UsageAccounts.Account
    let backend: String
    let color: Color
    let now: Date
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: PanelsTheme.Space.sm) {
                // The desktop shows the driver's own icon, drawn in the driver's colour (Claude
                // orange, Codex monochrome); the bundled marks are single-colour, so they take it.
                ConversationBackendMark(backend: account.backendKey).foregroundStyle(color)
                Text(backend).panelsScaledFont(size: PanelsTheme.Web.rowSize, weight: .semibold)
                    .foregroundStyle(PanelsTheme.Web.strong).lineLimit(1).layoutPriority(1)
                if let label = account.accountLabel {
                    Text(label).panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
            if !account.checking, let failure = UsagePresentation.failureNote(account, now: now) {
                Text(failure).panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.error)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if account.observedAt == nil || account.windows.isEmpty {
                Text(account.checking ? "Reading…" : "No figures yet.")
                    .panelsScaledFont(size: PanelsTheme.Web.smallSize).foregroundStyle(PanelsTheme.Web.tertiary)
                    .frame(minHeight: 24)
            } else {
                ForEach(UsagePresentation.windowGroups(account.windows), id: \.modelScope) { group in
                    if let scope = group.modelScope {
                        Text(scope.uppercased())
                            .panelsScaledFont(size: 11, weight: .medium).tracking(0.66)
                            .foregroundStyle(PanelsTheme.Web.tertiary)
                            .padding(.top, PanelsTheme.Space.sm).padding(.bottom, 2)
                            .accessibilityAddTraits(.isHeader)
                    }
                    ForEach(group.rows, id: \.window.id) { row in limit(row.window, label: row.label) }
                }
            }
        }
    }

    private func limit(_ window: UsageAccounts.Window, label: String) -> some View {
        let left = window.displayedPercentLeft
        let reset = UsagePresentation.resetsIn(window.resetsAt, now: now)
        let spent = !account.checking && UsagePresentation.nearlySpent(window.usedPercent)
        let name = Text(label).foregroundStyle(PanelsTheme.Web.secondary).lineLimit(1).fixedSize()
            .frame(minWidth: 58, alignment: .leading)
        let bar = Capsule().fill(PanelsTheme.Web.recessed).frame(height: 4)
            .overlay(alignment: .leading) {
                GeometryReader { track in
                    Capsule().fill(spent ? PanelsTheme.Web.error : color)
                        .frame(width: track.size.width * Double(left) / 100)
                        .opacity(account.checking ? 0 : 1)
                }
            }
            .overlay { if account.checking { UsageBarSweep() } }
            .clipShape(Capsule())
            .frame(minWidth: 24)
        let time = Text(reset ?? "—")
            .fontWeight(reset == nil ? .regular : .medium).monospacedDigit()
            .foregroundStyle(account.checking ? PanelsTheme.Web.tertiary : spent ? PanelsTheme.Web.error
                             : reset == nil ? PanelsTheme.Web.tertiary : PanelsTheme.Web.strong)
            .lineLimit(1).fixedSize()
        return Group {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the bar takes its own line under the name and the time.
                VStack(spacing: PanelsTheme.Space.xs) {
                    HStack { name; Spacer(minLength: PanelsTheme.Space.sm); time }
                    bar
                }.padding(.vertical, 2)
            } else {
                HStack(spacing: 10) { name; bar; time.frame(minWidth: 62, alignment: .trailing) }
            }
        }
        .panelsScaledFont(size: PanelsTheme.Web.smallSize)
        .frame(minHeight: 24)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(window.label)
        .accessibilityValue(reset.map { "\(left)% left, resets in \($0)" } ?? "\(left)% left")
    }
}

/// The desktop's reading sweep: a soft light that crosses an empty bar while its account is checked.
private struct UsageBarSweep: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var travelled = false
    var body: some View {
        GeometryReader { track in
            LinearGradient(colors: [.clear, PanelsTheme.lift.opacity(0.16), .clear], startPoint: .leading, endPoint: .trailing)
                .frame(width: track.size.width * 0.36)
                .offset(x: travelled ? track.size.width * 1.0 : -track.size.width * 0.36)
        }
        .opacity(reduceMotion ? 0 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { travelled = true }
        }
    }
}

/// An icon of the row's second card: a 44 pt target with the desktop's 32 pt wash, which
/// shows while it is pressed or its card is open.
private struct SidebarPlaceStyle: ButtonStyle {
    let open: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(open || configuration.isPressed ? PanelsTheme.Web.strong : PanelsTheme.Web.secondary)
            .frame(width: 32, height: 32)
            .background(open ? PanelsTheme.Web.selected : configuration.isPressed ? PanelsTheme.Web.hover : .clear,
                        in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
            .frame(width: 44, height: SidebarBottomMetrics.row)
            .contentShape(Rectangle())
    }
}

private struct SidebarTitleBounds: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

/// The card owns the crop. Its name sets the height and never competes with the signal for space.
private struct SidebarPortraitStyle: ButtonStyle {
    typealias Rail = PanelsTheme.Web.Rail
    let width: CGFloat
    let title: String
    let look: AvatarLook?
    let signal: ConversationSignal?
    @ScaledMetric(relativeTo: .title3) private var titleSize = Rail.titleSize
    @ScaledMetric(relativeTo: .title3) private var inlineWidth: CGFloat = 240

    @Environment(\.colorScheme) private var scheme
    private var colours: ColourSteps {
        let palette = scheme == .light ? PanelsTheme.PageKit.paperColours : PanelsTheme.PageKit.avatarColours
        return palette[FeltPainter.Look.colourIndex(look?.colour ?? "colour-steel")]
    }

    func makeBody(configuration: Configuration) -> some View {
        let lineHeight = titleSize * Rail.titleLine / Rail.titleSize
        let narrow = width <= 306
        let size: CGFloat = narrow ? 88 : 104
        let cardWidth = width - 2 * Rail.inset
        // Reserve the portrait, insets, gap and signal before testing whole words.
        let nameWidth = cardWidth - size - 24 - Rail.gap - 16
        let font = UIFont.systemFont(ofSize: titleSize, weight: .semibold)
        let stacked = cardWidth < inlineWidth || title.split(whereSeparator: \.isWhitespace).contains { word in
            let attributes: [NSAttributedString.Key: Any] = [.font: font, .kern: -0.014 * titleSize]
            return (String(word) as NSString).size(withAttributes: attributes).width > nameWidth
        }
        let name = configuration.label
            .font(.system(size: titleSize, weight: .semibold))
            .tracking(-0.014 * titleSize)
            .lineSpacing(max(0, lineHeight - UIFont.systemFont(ofSize: titleSize).lineHeight))
            .foregroundStyle(PanelsTheme.Web.strong)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .anchorPreference(key: SidebarTitleBounds.self, value: .bounds) { $0 }
            .frame(maxWidth: .infinity, minHeight: Rail.titleLine, alignment: .leading)

        Group {
            if stacked {
                VStack(alignment: .leading, spacing: Rail.gap) {
                    HStack {
                        portrait(size: 72)
                        Spacer()
                        mark
                    }
                    name
                }.padding(12)
            } else {
                // The shell offers 85% of the window, so a 360 pt phone gives the panel 306 pt.
                HStack(spacing: Rail.gap) {
                    name
                    mark
                }
                .padding(12)
                .padding(.leading, size)
                .frame(minHeight: 96)
                .overlay(alignment: .bottomLeading) {
                    portrait(size: size).offset(x: narrow ? 0 : 4, y: narrow ? 8 : 12)
                }
            }
        }
        .backgroundPreferenceValue(SidebarTitleBounds.self) { anchor in
            if let look, let anchor {
                GeometryReader { geometry in
                    let title = geometry[anchor]
                    let protect = !stacked && (title.height > lineHeight || title.maxX >= geometry.size.width - 80)
                    SidebarScene(character: look.avatar.character, colours: colours, light: scheme == .light,
                                 title: protect ? title : nil, stacked: stacked, size: geometry.size)
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
        .contentShape(Rectangle())
        .modifier(SidebarPressReport(pressed: configuration.isPressed))
    }

    private func portrait(size: CGFloat) -> some View {
        ZStack {
            if let look {
                FeltImage(look: .init(look, markStep: .lit), size: size, role: .mini)
                    .id(look.avatar.character)
            }
        }.frame(width: size, height: size)
    }

    private var mark: some View {
        ZStack {
            if signal?.messageForOwner == true {
                Circle().fill(colours.light).frame(width: 8, height: 8)
            } else if signal?.activity.holdsWork == true {
                RingSpinner(size: .compact, color: PanelsTheme.Web.railRow)
            }
        }.frame(width: 16, height: Rail.titleLine).accessibilityHidden(true)
    }
}

/// A sidebar choice keeps the normal iOS press: its pressed look shows while the finger is down.
/// A long press opens Copy, and the release after it does not open the page.
private struct SidebarChoice<Label: View>: View {
    let copy: String
    var usesNativeHold = false
    let action: () -> Void
    @ViewBuilder let label: () -> Label
    @State private var gate = SidebarChoiceGate()
    var body: some View {
        Button(action: { if gate.opens() { action() } }, label: label)
            .systemCopyText(copy, tookPress: $gate.longPressed, usesNativeHold: usesNativeHold)
            .environment(\.sidebarChoicePressChanged) { pressed in
                if pressed { gate.pressBegan() }
                // The release's action, if any, runs in this turn. The mark goes after it, so a
                // press that ends without an action, as a cancel does, leaves nothing behind.
                else { DispatchQueue.main.async { gate.pressSettled() } }
            }
    }
}

/// Whether a sidebar choice's action opens its page. A long press marks its own press, and
/// that press's release does not open the page. The mark lasts only until the press ends.
struct SidebarChoiceGate {
    var longPressed = false
    mutating func pressBegan() { longPressed = false }
    mutating func pressSettled() { longPressed = false }
    mutating func opens() -> Bool {
        defer { longPressed = false }
        return !longPressed
    }
}

extension EnvironmentValues {
    /// Set by a sidebar choice; its button style reports each change of the pressed state.
    @Entry var sidebarChoicePressChanged: ((Bool) -> Void)? = nil
}

/// Reports a sidebar button style's pressed state to its choice.
private struct SidebarPressReport: ViewModifier {
    let pressed: Bool
    @Environment(\.sidebarChoicePressChanged) private var changed
    func body(content: Content) -> some View {
        content.onChange(of: pressed) { _, pressed in changed?(pressed) }
    }
}

private struct SidebarCardStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .modifier(SidebarPressReport(pressed: configuration.isPressed))
            .background(configuration.isPressed ? PanelsTheme.Web.hover : PanelsTheme.Web.rail)
            .clipShape(RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
    }
}

private struct SidebarButtonStyle: ButtonStyle {
    var resting = PanelsTheme.Web.railRow
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .modifier(SidebarPressReport(pressed: configuration.isPressed))
            .foregroundStyle(configuration.isPressed ? PanelsTheme.Web.strong : resting)
            .background(configuration.isPressed ? PanelsTheme.Web.hover : .clear, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
    }
}
