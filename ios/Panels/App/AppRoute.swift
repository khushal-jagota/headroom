import Foundation

/// What sits below an open artifact, chosen by where it was opened from: the composer
/// of that page's conversation, or the Review card's own note or reply.
enum ArtifactDock: Hashable {
    case conversation(ConversationOwner)
    case reviewProposal(itemID: String)
    case reviewMessage(itemID: String)
}

enum AppRoute: Hashable {
    case chief
    case review
    /// The full conversation page. `linked` marks a link to one exact conversation,
    /// which reads as history once a newer conversation becomes current.
    case conversation(owner: ConversationOwner, id: String?, linked: Bool = true)
    case orchestrator(String)
    case ticket(String)
    case artifact(owner: ArtifactOwner, path: String, title: String, dock: ArtifactDock)
    case usage, vps, settings, updates

    static func artifact(_ target: ArtifactTarget, dock: ArtifactDock) -> AppRoute {
        .artifact(owner: target.owner, path: target.path, title: target.title, dock: dock)
    }

    /// Prose pushes a destination on the current stack so Back returns to the link.
    static func proseLink(_ url: URL, baseURL: URL, conversationOwner: ConversationOwner) -> AppRoute? {
        guard let resolved = URL(string: url.absoluteString, relativeTo: baseURL)?.absoluteURL else { return nil }
        if let target = ArtifactTarget.from(resolved, baseURL: baseURL) {
            return .artifact(target, dock: .conversation(conversationOwner))
        }
        switch ArtifactLink.screen(resolved, baseURL: baseURL) {
        case .orchestrator(let id): return .orchestrator(id)
        case .ticket(let id), .review(ticketID: .some(let id)): return .ticket(id)
        case .chief: return .chief
        case .review(ticketID: nil): return .review
        case nil: return nil
        }
    }
}
