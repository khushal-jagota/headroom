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
            .modifier(PageArtifactNavigation(holder: holder))
    }
    private func follow() async {
        let session = editOwner.holder(holder, api: store.client, resources: store.resources); pageSession = session
        session.acquire()
        defer { session.release() }
        await session.refresh()
        do { try await Task.sleep(for: .seconds(365 * 24 * 60 * 60)) } catch { }
    }
}

/// Keep ordinary managed links in the native reader, with the document holder's conversation.
struct PageArtifactNavigation: ViewModifier {
    let holder: PageHolder?
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry
    func body(content: Content) -> some View {
        content.environment(\.openURL, OpenURLAction { url in
            if let target = ArtifactTarget.from(url, baseURL: store.baseURL) {
                let route = AppRoute.artifact(target, dock: .conversation(holder?.conversationOwner ?? target.owner.conversationOwner))
                if let textEntry { textEntry.endEditingBeforeNavigation { openRoute(route) } }
                else { openRoute(route) }
                return .handled
            }
            return .systemAction
        })
    }
}
