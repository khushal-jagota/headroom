import SwiftUI
import UIKit

struct ChiefView: View {
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<ChiefRoster> { store.resources.handle(ChiefResources.roster) }
    /// Starts the reads that `settled` waits for, when the Chief is chosen.
    static func open(resources: ResourceOwner) -> [OpenedRead] {
        [resources.handle(ChiefResources.roster).open()] + HolderFirstReads(.chief, resources: resources).open()
    }
    private var chief: ChiefRosterEntry? { resource.value?.chiefOfStaff }
    private var error: String? { resource.error }
    private var firstReads: HolderFirstReads { HolderFirstReads(.chief, resources: store.resources) }
    /// The Tickets and sections show together, once each of their reads has answered.
    private var settled: Bool { chief != nil && firstReads.answered }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    AgentPageTitle(title: chief?.label ?? store.chief?.label ?? "Chief of Staff", owner: .chief)
                    AgentRecap(recap: chief?.recap ?? store.chief?.recap ?? "")
                }
                if settled { AfterSidebarClose { HolderContent(holder: .chief, editOwner: editOwner) } }
            }.padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.xl)
        }
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                AgentPageMenu(target: Principal(kind: "chief", id: "chief"), settled: nil) { await load(); await store.refresh() }
            }
        }
        .panelsScreen()
        .conversationNavigation(owner: .chief, conversationID: nil, refreshError: error, retry: { await load() })
        .resourceDemand(resource)
        .holderFirstReads(firstReads)
        .reload(onChangeOf: store.chiefStamp()) { await resource.revalidate() }
        .navigationDemand("chief", windows: [NavigationScope.children(of: .chief)])
        .panelsRefreshable { await load() }
        .screenLoadState("Chief of Staff", hasContent: settled, error: error) { await load() }
        .accessibilityIdentifier("chief-screen")
    }

    private func load() async { await resource.refresh() }

}

struct HolderTickets: View {
    let holder: PageHolder
    @Environment(AppStore.self) private var store
    @State private var through: [String: Int] = [:]
    @State private var loadingMore = false
    private func handles(_ filter: TicketFilter) -> [ResourceHandle<TicketsResponse>] {
        stride(from: 0, through: through[filter.rawValue] ?? 0, by: 30).map {
            store.resources.handle(HolderTicketResources.page(holder, filter: filter, offset: $0))
        }
    }
    private var allHandles: [ResourceHandle<TicketsResponse>] { TicketFilter.allCases.flatMap(handles) }
    private func response(_ filter: TicketFilter) -> TicketsResponse? {
        let pages = handles(filter).compactMap(\.value)
        guard let last = pages.last else { return nil }
        var seen: Set<String> = []
        return TicketsResponse(tickets: pages.flatMap(\.tickets).filter { seen.insert($0.id).inserted }, page: last.page)
    }
    private var avatars: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }
    private var markColour: Color {
        let owner = holder.id.map(AvatarOwner.manager) ?? .chief
        guard let look = AvatarDrafts.shared.shown(owner, in: avatars.value),
              let index = AvatarCatalog.colours.firstIndex(of: look.colour) else { return PanelsTheme.accent }
        return PanelsTheme.PageKit.avatarColours[index].fill
    }

    private var active: TicketsResponse? { response(.active) }
    private var backlogged: TicketsResponse? { response(.backlogged) }
    private var done: TicketsResponse? { response(.done) }
    private var error: String? { allHandles.compactMap(\.error).first }

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            if let active {
                if !active.tickets.isEmpty {
                    WorkerSections(tickets: store.withLiveMarks(active.tickets), markColour: markColour, showHistory: false)
                }
                loadMoreButton(page: active.page, filter: .active)
            }
            WorkerDisclosure(title: "Backlogged", count: backlogged?.page.matchCount ?? 0, unreadCount: store.withLiveMarks(backlogged?.tickets ?? []).filter { $0.conversationSignal?.messageForOwner == true }.count) {
                WorkerRows(tickets: WorkerGroup.ordered(store.withLiveMarks(backlogged?.tickets ?? [])), markColour: markColour)
                if let page = backlogged?.page { loadMoreButton(page: page, filter: .backlogged) }
            }
            WorkerDisclosure(title: "Done", count: done?.page.matchCount ?? 0, unreadCount: store.withLiveMarks(done?.tickets ?? []).filter { $0.conversationSignal?.messageForOwner == true }.count) {
                WorkerRows(tickets: WorkerGroup.ordered(store.withLiveMarks(done?.tickets ?? [])), markColour: markColour)
                if let page = done?.page { loadMoreButton(page: page, filter: .done) }
            }
        }
        .resourceDemand(avatars)
        .resourceDemand(allHandles)
        .reload(onChangeOf: holder.kind == .chief ? store.chiefStamp() : store.managerStamp(holder.id!)) { await revalidate() }
        if let error { LoadErrorView(message: error) { await load() } }
    }

    @ViewBuilder private func loadMoreButton(page: PageFacts, filter: TicketFilter) -> some View {
        if let offset = page.nextOffset {
            Button {
                Task { await loadMore(filter: filter, offset: offset) }
            } label: {
                HStack {
                    Text("Load more")
                    if loadingMore { RingSpinner(size: .compact).accessibilityHidden(true) }
                }.font(PanelsTheme.TypeScale.small).frame(minHeight: 44).frame(maxWidth: .infinity)
            }.disabled(loadingMore)
                .accessibilityValue(loadingMore ? "Loading more workers" : "")
        }
    }

    private func load() async {
        await withTaskGroup(of: Void.self) { group in
            for handle in allHandles { group.addTask { await handle.refresh() } }
        }
    }

    private func revalidate() async {
        await withTaskGroup(of: Void.self) { group in
            for handle in allHandles { group.addTask { await handle.revalidate() } }
        }
    }

    private func loadMore(filter: TicketFilter, offset: Int) async {
        guard !loadingMore else { return }
        loadingMore = true; defer { loadingMore = false }
        through[filter.rawValue] = offset
        let handle = store.resources.handle(HolderTicketResources.page(holder, filter: filter, offset: offset))
        await handle.refresh()
    }
}
