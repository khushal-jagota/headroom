import SwiftUI

/// Follow the same saved names and portraits as the sidebar, even while it is closed.
struct SharePortraits: ViewModifier {
    @Environment(AppStore.self) private var store

    private struct Roster: Equatable {
        let home: URL
        let names: [String: String]
        let chief: String
        let avatars: AvatarsResponse?
        let complete: Bool
    }

    private var roster: Roster? {
        guard let window = store.workspaceView?.window("rail_parents"), store.workspaceView?.mode == "current" else { return nil }
        let names = Dictionary(uniqueKeysWithValues: store.managers.filter { $0.settled != true }.map { ($0.id, $0.title) })
        return Roster(home: store.baseURL, names: names, chief: store.chief?.label ?? "Chief of Staff",
                      avatars: store.resources.handle(AvatarResources.all).value, complete: names.count == window.total)
    }

    func body(content: Content) -> some View {
        let current = roster
        return content.resourceDemand(store.resources.handle(AvatarResources.all))
            .task(id: current) {
                guard let current else { return }
                var names = current.names
                if !current.complete {
                    guard let all = try? await store.client.activeManagers(), !Task.isCancelled else { return }
                    names = Dictionary(all.map { ($0.id, $0.title) }, uniquingKeysWith: { _, last in last })
                }
                let chief = ShareSuggestion.identifier(home: current.home, owner: .chief)
                var active: Set<String> = [chief]
                var updates: [String: SharePortrait] = [:]
                if let avatars = current.avatars {
                    updates[chief] = SharePortrait(name: current.chief, look: avatars.chief.look)
                }
                for (id, title) in names {
                    let key = ShareSuggestion.identifier(home: current.home, owner: .manager(id))
                    active.insert(key)
                    if let entry = current.avatars?.entry(.manager(id)) {
                        updates[key] = SharePortrait(name: title, look: entry.look)
                    }
                }
                await ShareSuggestion.refresh(active: active, updates: updates)
            }
    }
}
