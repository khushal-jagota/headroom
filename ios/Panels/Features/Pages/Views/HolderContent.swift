import SwiftUI

/// Chief and Manager pages share Tickets and their authored page.
struct HolderContent: View {
    let holder: PageHolder
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    @State private var pageSession: PageSession?
    private var holderStamp: String? { holder.kind == .chief ? store.chiefStamp() : store.managerStamp(holder.id ?? "") }
    private var documentBlocks: [PageJSON] { (pageSession?.page?["blocks"].array ?? []).filter { $0.type != "tickets" } }
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
            HolderTickets(holder: holder)
            if let session = pageSession {
                if !documentBlocks.isEmpty {
                    PageBlocks(blocks: documentBlocks, session: session)
                        .accessibilityIdentifier("holder-document")
                }
                PageSaveFailure(session: session)
                if let error = session.readError { LoadErrorView(message: error) { await session.refresh() } }
            }
        }.task(id: "\(store.baseURL):\(holder.pagePath)") { await follow() }
            .reload(onChangeOf: holderStamp) { await pageSession?.refresh() }
            .modifier(ProseLinkNavigation(conversationOwner: holder.conversationOwner))
    }
    private func follow() async {
        let session = editOwner.holder(holder, api: store.client, resources: store.resources); pageSession = session
        session.acquire()
        defer { session.release() }
        // The page that holds this content started its first reads when it was chosen.
        await session.readAfterFirst()
        do { try await Task.sleep(for: .seconds(365 * 24 * 60 * 60)) } catch { }
    }
}

/// The first reads of a Chief or Manager page's Tickets and authored page. The page holds
/// them from the moment it is chosen, so the parts that mount after the Sidebar closes
/// draw with their data instead of one after another.
@MainActor struct HolderFirstReads {
    let tickets: [ResourceHandle<TicketsResponse>]
    let page: ResourceHandle<HolderPage>
    /// Charts fill their own frames, so the page does not wait for their readings.
    let readings: ResourceHandle<PageReadings>
    init(_ holder: PageHolder, resources: ResourceOwner) {
        tickets = TicketFilter.allCases.map { resources.handle(HolderTicketResources.page(holder, filter: $0, offset: 0)) }
        page = resources.handle(PageResources.holder(holder))
        readings = resources.handle(PageResources.holderReadings(holder, part: 0))
    }
    /// Each read the page waits for has its body or its failure.
    var answered: Bool { tickets.allSatisfy(\.answered) && page.answered }
    /// Starts the reads that `answered` waits for; see `ResourceHandle.open()`.
    func open() -> [() -> Void] { tickets.map { $0.open() } + [page.open()] }
}

extension View {
    func holderFirstReads(_ reads: HolderFirstReads) -> some View {
        resourceDemand(reads.tickets).resourceDemand(reads.page).resourceDemand(reads.readings)
    }
}
