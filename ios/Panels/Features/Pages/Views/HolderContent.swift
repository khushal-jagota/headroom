import SwiftUI

/// Chief and Manager pages share Tickets and their authored page.
struct HolderContent: View {
    let holder: PageHolder
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    @State private var pageSession: PageSession?
    private var holderStamp: String { (holder.kind == .chief ? store.chiefStamp() : store.managerStamp(holder.id ?? "")) ?? "" }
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
            .task(id: "\(store.baseURL):\(holderStamp)") { await pageSession?.refresh() }
            .modifier(ProseLinkNavigation(conversationOwner: holder.conversationOwner))
    }
    private func follow() async {
        let session = editOwner.holder(holder, api: store.client, resources: store.resources); pageSession = session
        session.acquire()
        defer { session.release() }
        await session.refresh()
        do { try await Task.sleep(for: .seconds(365 * 24 * 60 * 60)) } catch { }
    }
}
