import SwiftUI

/// A Sidebar destination. Each one owns a page path in the shell.
enum AppDestination: Hashable {
    case review, chief, manager(String), settings
}

/// Pushes a route onto the current destination's page path, so the page
/// survives a move to another destination and back.
struct OpenRouteAction {
    let open: (AppRoute) -> Void
    func callAsFunction(_ route: AppRoute) { open(route) }
}

/// Removes every artifact viewer at the top of the page path in one step, back to the
/// page they were opened from.
struct CloseArtifactsAction {
    let close: () -> Void
    func callAsFunction() { close() }
}

extension EnvironmentValues {
    @Entry var openRoute = OpenRouteAction { _ in }
    @Entry var closeArtifacts = CloseArtifactsAction {}
}

struct ProseLinkNavigation: ViewModifier {
    let conversationOwner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry

    func body(content: Content) -> some View {
        content.environment(\.openURL, OpenURLAction { url in
            guard let route = AppRoute.proseLink(url, baseURL: store.baseURL, conversationOwner: conversationOwner)
            else { return .systemAction }
            if let textEntry { textEntry.endEditingBeforeNavigation { openRoute(route) } }
            else { openRoute(route) }
            return .handled
        })
    }
}

/// A NavigationStack whose pushes all go through one page path. A page and the full
/// conversation pushed from it share one conversation model through this stack's shelf.
struct RouteStack<Root: View>: View {
    @Binding var path: [AppRoute]
    @ViewBuilder let root: () -> Root
    @State private var conversationModels = ConversationModelShelf()
    var body: some View {
        NavigationStack(path: $path) {
            root()
                .navigationDestination(for: AppRoute.self) { RouteDestination(route: $0) }
        }
        .environment(\.openRoute, OpenRouteAction { path.append($0) })
        .environment(\.closeArtifacts, CloseArtifactsAction {
            var trimmed = path
            while case .artifact = trimmed.last { trimmed.removeLast() }
            if trimmed != path { path = trimmed }
        })
        .environment(\.conversationModels, conversationModels)
    }
}

struct RouteDestination: View {
    let route: AppRoute
    @Environment(AppStore.self) private var store
    @Environment(ReviewSavedWork.self) private var savedReviewWork
    @Environment(ReviewSession.self) private var reviewSession
    private var pageEdits: PageSessionRoute { store.pageEdits }
    var body: some View {
        destination
            .onChange(of: pageEdits.unfinishedKeys) { _, _ in pageEdits.prune() }
    }

    @ViewBuilder private var destination: some View {
        switch route {
        case .chief: ChiefView(editOwner: pageEdits)
        case .review:
            ReviewView(savedWork: savedReviewWork, session: reviewSession, startsOnSummary: true)
                .toolbar(.visible, for: .navigationBar)
        case .conversation(let owner, let id, let linked):
            ConversationScreen(owner: owner, conversationID: id, linked: linked)
        case .orchestrator(let id): OrchestratorView(managerID: id, editOwner: pageEdits)
        case .ticket(let id): TicketView(ticketID: id)
        case .artifact(let owner, let path, let title, let dock):
            ArtifactViewerView(owner: owner, path: path, title: title, dock: dock)
        case .usage: UsageView()
        case .vps: VPSView()
        case .updates: UpdatesView()
        case .settings: SettingsView()
        }
    }
}
