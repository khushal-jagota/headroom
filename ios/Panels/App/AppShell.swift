import SwiftUI
import UIKit

/// One destination is on screen and mounted at a time, in its own NavigationStack.
/// The shell keeps every destination's page path, so a return shows the page left.
struct AppShell: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationController.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var updateRequired = false
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    @State private var destination: AppDestination = .review
    @State private var paths: [AppDestination: [AppRoute]] = [:]
    /// The Sidebar's offset lives in this object, so a moving finger redraws the Sidebar, not the shell.
    @State private var sidebar = SidebarPresentation()
    /// The panel's width, from the shell's geometry, for the Sidebar button.
    @State private var sidebarWidth: CGFloat = 0
    /// Card closes still sliding over the page they opened.
    @State private var arrivals = 0
    /// The last card close. A later destination drops its page switch.
    @State private var cardClose: SidebarCardClose?

    private var currentPath: [AppRoute] { paths[destination] ?? [] }
    /// The server-owned Review queue. Version probing refreshes it on every change signal.
    private var reviewQueue: ResourceHandle<ReviewQueueResponse> { store.reviewQueueResource }

    var body: some View {
        GeometryReader { geometry in
            let width = min(geometry.size.width * 0.85, 400)
            ZStack(alignment: .leading) {
                stack
                    .gesture(SidebarEdgePan(enabled: !sidebar.open && currentPath.isEmpty,
                                            began: edgeDragBegan,
                                            changed: { sidebar.drag($0, width: width) },
                                            ended: { edgeDragEnded(velocity: $0, width: width) }))
                if sidebar.shown {
                    SidebarOverlay(presentation: sidebar, width: width, current: destination, reviewBadge: reviewBadge,
                                   settingsPlace: settingsPlace, select: select, openSettings: openSettings, close: closeSidebar,
                                   beginDrag: sidebar.beginDrag,
                                   drag: { sidebar.drag($0, width: width) },
                                   endDrag: { sidebar.endDrag(velocity: $0, width: width, reduceMotion: reduceMotion) })
                        // The presentation mounts and removes the layer once it has settled, so no transition plays.
                        .transition(.identity)
                }
            }
            .onChange(of: width, initial: true) { _, width in
                sidebarWidth = width
                sidebar.fit(width: width)
            }
        }
        .task {
            while !Task.isCancelled {
                updateRequired = NativeBuildGate.requiresUpdate(store.baseURL)
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
        }
        .background {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ServerConnectionCoverPresenter(store: store, updateRequired: updateRequired,
                    update: store.updateActions.cover(store.updateStatus, connected: store.updateConnected, now: context.date))
            }
        }
        .onChange(of: store.updateStatus?.answerKey, initial: true) { _, _ in
            store.updateActions.observe(store.updateStatus)
        }
        .allowsHitTesting(!store.contentCovered)
        .accessibilityHidden(store.contentCovered)
        // An artifact opened from a Review card docks that card's own controls, on the
        // same session and saved work as the card.
        .environment(savedReviewWork)
        .environment(reviewSession)
        .task(id: notifications.pendingOpen?.id) { openNotification() }
        .task(id: "push:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await notifications.refresh(using: store.client) }
        }
        .alert("Notification", isPresented: Binding(get: { notifications.routingError != nil }, set: { if !$0 { notifications.routingError = nil } })) {
            Button("OK") { notifications.routingError = nil }
        } message: { Text(notifications.routingError ?? "") }
        .onChange(of: ReviewSavedWork.Key(server: LocalStore.server(store.baseURL), revision: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))), initial: true) { _, key in
            savedReviewWork.refresh(key.server)
        }
        // The shell keeps Review's queue current wherever the owner is, so the card on
        // screen is always in the latest window and a return finds it as it is.
        .onChange(of: reviewInputs, initial: true) { _, _ in
            reviewSession.update(store: store, savedWork: savedReviewWork,
                                 freshSession: store.connection == "Following changes" ? store.connectionSession : nil)
        }
        .resourceDemand(reviewQueue)
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { reviewSession.leaveApp(session: store.connectionSession) }
        }
        // Owner override: a destination change selects; pushes and back navigation give a light impact.
        .onChange(of: destination) { _, _ in Haptics.play(.selection) }
        .onChange(of: paths) { old, new in if old[destination] != new[destination] { Haptics.play(.tap) } }
        .onChange(of: store.baseURL) { _, _ in
            cardClose?.dropSwitch()
            paths = [:]; reviewSession = ReviewSession(); sidebar.reset()
            if destination != .review { showDestination(.review) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let error = LocalStore.shared.outgoingError ?? LocalStore.shared.saveError { Text(error).font(.footnote).foregroundStyle(PanelsTheme.error).padding(8) }
        }
        .onChange(of: Outbox.shared.networkAvailable) { _, available in
            if available, scenePhase == .active {
                store.resources.resumeActiveReads()
                Task { await store.refresh() }
            }
        }
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await Outbox.shared.run(api: store.client) }
        }
        // The one foreground entry into the store. The Sidebar's cards join the scope
        // first and stay in it, so opening the Sidebar never changes the stream.
        .task(id: "\(store.baseURL.absoluteString):\(AppStore.follows(scenePhase))") {
            store.setNavigationDemand("sidebar", [ViewWindowRequest(section: "rail_parents", limit: NavigationScope.maximumWindowRows)])
            if AppStore.follows(scenePhase) { await store.run() }
        }
    }

    // MARK: Destinations

    private var stack: some View {
        let shown = destination
        return RouteStack(path: Binding(get: { paths[shown] ?? [] }, set: { paths[shown] = $0 })) {
            root(shown)
        }
        .id(shown)
        .environment(\.sidebarPageArriving, arrivals > 0)
    }

    @ViewBuilder private func root(_ destination: AppDestination) -> some View {
        switch destination {
        case .review:
            // Review keeps its own header row; the Sidebar button takes its empty leading corner.
            ReviewView(savedWork: savedReviewWork, session: reviewSession, isActive: currentPath.isEmpty && scenePhase == .active)
            .toolbar(.hidden, for: .navigationBar)
            .overlay(alignment: .topLeading) { reviewSidebarButton.padding(.leading, 16).padding(.top, 4) }
        case .chief: RouteDestination(route: .chief).toolbar { sidebarToolbarItem }
        case .manager(let id): RouteDestination(route: .orchestrator(id)).toolbar { sidebarToolbarItem }
        case .settings: RouteDestination(route: .settings).toolbar { sidebarToolbarItem }
        }
    }

    private var sidebarToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) { sidebarButton }
    }

    private var sidebarButton: some View {
        Button { openSidebar(width: sidebarWidth) } label: { Image(systemName: "sidebar.left") }
            .accessibilityLabel("Open sidebar")
            .accessibilityIdentifier("sidebar-button")
    }

    /// Review has no bar, so its button carries the bar button's own look.
    @ViewBuilder private var reviewSidebarButton: some View {
        if #available(iOS 26.0, *) {
            sidebarButton.buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
        } else {
            sidebarButton.buttonStyle(.bordered).buttonBorderShape(.circle).controlSize(.large)
        }
    }

    private func showDestination(_ next: AppDestination) {
        guard next != destination else { return }
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) { destination = next }
    }

    /// The Settings place on screen, for the Sidebar's Settings card; nil away from Settings.
    private var settingsPlace: SettingsPlace? {
        destination == .settings ? SettingsPlace.shown(tab: store.settingsTab, path: paths[.settings] ?? []) : nil
    }

    /// A place in the Sidebar's Settings card: Settings at that tab, or the page under it.
    /// The tab and page are set when the page switches, under the same server check.
    private func openSettings(_ place: SettingsPlace) {
        select(.settings, arrive: {
            if let tab = place.tab { store.settingsTab = tab }
            paths[.settings] = place.route.map { [$0] } ?? []
        })
    }

    private func select(_ next: AppDestination) { select(next, arrive: {}) }

    /// Starts the reads that a chosen page waits for.
    private func openReads(_ next: AppDestination) -> [OpenedRead] {
        switch next {
        case .manager(let id): OrchestratorView.open(id, resources: store.resources)
        case .chief: ChiefView.open(resources: store.resources)
        case .review, .settings: []
        }
    }

    /// Switches to `next`. `arrive` sets up the page as it switches; a server switch during the
    /// Sidebar's close cancels both.
    private func select(_ next: AppDestination, arrive: @escaping () -> Void) {
        if next == .review {
            reviewSession.showSummary()
            paths[.review] = []
        }
        cardClose?.dropSwitch()
        let server = store.baseURL
        if next != destination, !reduceMotion, sidebar.shown {
            // Building the page holds the main thread, so its reads start here, at the choice,
            // and the page switch waits until they are on their way.
            let opened = openReads(next)
            if let close = SidebarCardClose.start(panelOffset: sidebar.offset, dim: sidebar.progress(width: sidebarWidth),
                                                  ready: { opened.allSatisfy(\.started) },
                                                  switchPage: { if store.baseURL == server { arrive(); showDestination(next) } },
                                                  end: { opened.forEach { $0.release() }; arrivals -= 1; if arrivals == 0 { cardClose = nil } }) {
                cardClose = close
                arrivals += 1
                sidebar.reset()
                return
            }
            NextFrame.run { opened.forEach { $0.release() } }
        }
        arrive()
        showDestination(next)
        closeSidebar()
    }

    /// What Review's queue is derived from: `/api/review/queue`, the navigation view (for moved-reviewer
    /// notices), saved outbox work, and the stream's session.
    private var reviewInputs: [String] {
        [store.baseURL.absoluteString, String(reviewQueue.entry.publication), String(reviewQueue.isStale),
         store.view?.contentVersion ?? "", savedReviewWork.key.map { "\($0.server):\($0.revision)" } ?? "",
         store.connection, String(store.connectionSession)]
    }

    private var reviewBadge: Int {
        let count = store.counts?.review ?? store.review?.entryTotal ?? 0
        guard let review = store.review else { return count }
        let pending = ReviewSavedWork.pendingDecisionTickets(in: review.items,
            decisions: savedReviewWork.decisions(LocalStore.server(store.baseURL)))
        return review.reviewBadge(count: count, pendingDecisionTickets: pending)
    }

    // MARK: Sidebar

    private func openSidebar(width: CGFloat) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Haptics.play(.tap)
        sidebar.show(width: width, reduceMotion: reduceMotion)
    }

    private func closeSidebar() {
        sidebar.hide(reduceMotion: reduceMotion)
    }

    /// A drag from the leading screen edge of a root page opens the Sidebar under the finger.
    private func edgeDragBegan() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Haptics.prepare(.snap)
        sidebar.beginDrag()
    }

    private func edgeDragEnded(velocity: CGFloat, width: CGFloat) {
        if sidebar.endDrag(velocity: velocity, width: width, reduceMotion: reduceMotion) { Haptics.play(.snap) }
    }

    // MARK: Notifications

    /// A Ticket opens on top of Review; Chief and a Manager open their own destination.
    private func openNotification() {
        guard let destination = notifications.consumeOpen(for: store.baseURL) else { return }
        cardClose?.dropSwitch()
        sidebar.reset()
        switch destination {
        case .review(let ticketID):
            if ticketID == nil { reviewSession.showSummary() }
            paths[.review] = ticketID.map { [.ticket($0)] } ?? []
            showDestination(.review)
        case .ticket(let id): paths[.review] = [.ticket(id)]; showDestination(.review)
        case .orchestrator(let id): paths[.manager(id)] = []; showDestination(.manager(id))
        case .chief: paths[.chief] = []; showDestination(.chief)
        }
    }
}

/// The system screen-edge pan: it claims only drags that start at the leading edge,
/// so taps there, tables, chart scrubbing and card swipes keep working. It is off on
/// pushed pages, where the same edge belongs to the system Back swipe.
private struct SidebarEdgePan: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let began: () -> Void
    let changed: (CGFloat) -> Void
    /// The release speed, in points per second.
    let ended: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIScreenEdgePanGestureRecognizer {
        let recognizer = UIScreenEdgePanGestureRecognizer()
        recognizer.edges = .left
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        let translation = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began: began(); changed(translation)
        case .changed: changed(translation)
        case .ended: ended(recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }

    /// Some Settings pages push outside the shell's path. The edge under the finger
    /// belongs to Back whenever its navigation stack holds more than its root.
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let view = recognizer.view else { return false }
            var responder: UIResponder? = view.hitTest(recognizer.location(in: view), with: nil)
            while let current = responder {
                if let navigation = current as? UINavigationController { return navigation.viewControllers.count <= 1 }
                responder = current.next
            }
            return true
        }
    }
}
