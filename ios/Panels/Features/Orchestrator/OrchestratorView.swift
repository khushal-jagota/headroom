import SwiftUI
import UIKit

struct OrchestratorView: View {
    let managerID: String
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<ManagerDetail> { store.resources.handle(ManagerResources.detail(managerID)) }
    /// Starts the reads that `settled` waits for, when the Manager is chosen.
    static func open(_ managerID: String, resources: ResourceOwner) -> [() -> Void] {
        [resources.handle(ManagerResources.detail(managerID)).open(), resources.handle(ManagerResources.content(managerID)).open()]
            + HolderFirstReads(.manager(managerID), resources: resources).open()
    }
    private var detail: ManagerDetail? { resource.value }
    // The workspace read resolves IDs retained in links through the home's cutover map.
    private var currentManagerID: String { detail?.id ?? managerID }
    private var contentResource: ResourceHandle<ManagerDocumentContent> { store.resources.handle(ManagerResources.content(currentManagerID)) }
    private var error: String? { resource.error ?? contentResource.error }
    private var firstReads: HolderFirstReads { HolderFirstReads(.manager(currentManagerID), resources: store.resources) }
    /// The recap, Tickets and sections show together, once each of their reads has answered.
    private var settled: Bool { detail != nil && contentResource.answered && firstReads.answered }

    private var summary: ManagerSummary? { store.managers.first { $0.id == currentManagerID } }
    private var liveSignal: ConversationSignal? { store.presentation?.managersById[currentManagerID]?.signal.conversationSignal }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    AgentPageTitle(title: detail?.title ?? summary?.title ?? "Manager", signal: liveSignal ?? detail?.conversationSignal ?? summary?.conversationSignal)
                    if settled, let detail {
                        AgentRecap(recap: contentResource.value?.recap ?? detail.recap)
                    }
                }
                if settled, let detail {
                    AfterSidebarClose {
                        HolderContent(holder: .manager(detail.id), editOwner: editOwner)
                        VStack(spacing: 0) {
                            Divider().overlay(PanelsTheme.border)
                            ArtifactsRow(owner: ArtifactOwner(kind: .manager, id: detail.id), count: detail.artifacts.count)
                        }.font(PanelsTheme.TypeScale.body)
                    }
                }
            }.padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.xl)
        }
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                AgentPageMenu(target: Principal(kind: "manager", id: currentManagerID), settled: detail?.settled ?? false) { await load(); await store.refresh() }
            }
        }
        .panelsScreen()
        .conversationNavigation(owner: .manager(currentManagerID), conversationID: detail?.manager.conversationId, refreshError: error, retry: { await load() })
        .navigationDemand("manager:\(currentManagerID)", selected: .manager(currentManagerID), windows: [NavigationScope.children(of: .manager(currentManagerID))])
        // Rebind the dock and navigation demand if the workspace replaces the link's ID.
        .id(currentManagerID)
        .resourceDemand(resource)
        .resourceDemand(contentResource)
        .holderFirstReads(firstReads)
        .reload(onChangeOf: store.managerStamp(currentManagerID)) { await resource.refresh() }
        .panelsRefreshable { await load() }
        .screenLoadState("orchestrator", hasContent: settled, error: error) { await load() }
        .accessibilityIdentifier("orchestrator-screen")
    }

    private func load() async {
        store.resources.invalidate([resource.key, contentResource.key])
        async let detail: Void = resource.refresh()
        async let content: Void = contentResource.refresh()
        _ = await (detail, content)
    }

}

struct AgentPageTitle: View {
    let title: String
    var signal: ConversationSignal? = nil
    var body: some View {
        let unread = signal?.messageForOwner == true ? signal : nil
        HStack(alignment: .center) {
            PanelsSelectableText(title, font: .systemFont(ofSize: UIFont.preferredFont(forTextStyle: .title1).pointSize, weight: .semibold), color: UIColor(PanelsTheme.strong))
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            Spacer(minLength: PanelsTheme.Space.sm)
            ConversationSignalMark(signal: unread)
        }.conversationAccessibility(label: title, signal: unread)
    }
}

enum AgentPageLayout {
    static let gutter: CGFloat = 20
    static let rowInset: CGFloat = 14
}

