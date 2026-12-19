import CryptoKit
import Foundation

/// Names can change, and two homes can use the same Manager ID. Never put the home URL in an intent.
enum ShareSuggestion {
    static func identifier(home: URL, owner: ConversationOwner) -> String {
        SHA256.hash(data: Data((home.absoluteString + "\n" + owner.path).utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

struct ShareManager: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let title: String
    let project: String
}

private struct ShareManagerPage: Decodable {
    struct Pagination: Decodable { let nextOffset: Int? }
    let managers: [ShareManager]
    let page: Pagination?
}

extension MessageTransport {
    /// A partial list cannot prove that a Manager settled.
    func activeManagers() async throws -> [ShareManager] {
        var result: [ShareManager] = []
        var offset = 0
        while true {
            var request = try self.request(try url("/api/managers", query: [
                .init(name: "detail", value: "summary"), .init(name: "settled", value: "false"),
                .init(name: "limit", value: "100"), .init(name: "offset", value: String(offset))]))
            request.timeoutInterval = 25
            let (data, response) = try await self.data(for: request, navigation: false)
            try Self.validate(response, data: data)
            let page = try Self.decoder().decode(ShareManagerPage.self, from: data)
            result += page.managers
            guard let next = page.page?.nextOffset else { return result }
            offset = next
        }
    }
}

#if os(iOS)
import Intents
import UIKit
import os

/// The app publishes the avatar choices. Both processes paint only the recipient
/// of an accepted message, from the artwork in the containing app.
struct SharePortrait: Codable, Equatable, Sendable {
    let name: String
    let look: AvatarLook

    func image() throws -> Data? {
        let bundle = Bundle.main
        let app = bundle.bundleURL.pathExtension == "appex"
            ? Bundle(url: bundle.bundleURL.deletingLastPathComponent().deletingLastPathComponent()) : bundle
        guard let app else { return nil }
        let choice = FeltPainter.Look(look, markStep: .rest)
        let portrait = try FeltPainter(bundle: app).image(choice, points: 120, scale: 3, role: .mini)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: 360, height: 360)
        return UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            UIColor(AvatarPalette.avatarColours[choice.colour].deep).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let edge = CGFloat(FeltPainter.edge)
            let inset = (size.width - edge) / 2
            UIImage(cgImage: portrait).draw(in: CGRect(x: inset, y: inset, width: edge, height: edge))
        }
    }
}

extension ShareSuggestion {
    private static let log = Logger(subsystem: "com.khushaljagota.panels", category: "Share suggestions")
    private static let key = "Share portraits"

    private static func portraits() -> [String: SharePortrait] {
        guard let data = SharedServerAddress.data(for: key) else { return [:] }
        return (try? JSONDecoder().decode([String: SharePortrait].self, from: data)) ?? [:]
    }

    /// Only a full active list can establish that a Manager disappeared. Keep the old key
    /// if SiriKit fails, so another refresh can retry the deletion.
    static func refresh(active: Set<String>, updates: [String: SharePortrait]) async {
        let old = portraits()
        var next = old.merging(updates) { _, new in new }
        for id in old.keys where !active.contains(id) {
            guard !Task.isCancelled else { return }
            do {
                try await INInteraction.delete(with: id)
                log.info("Removed a share suggestion")
                next[id] = nil
            } catch { log.error("Could not remove a share suggestion: \(error.localizedDescription)") }
        }
        guard !Task.isCancelled else { return }
        if old != next, let data = try? JSONEncoder().encode(next) {
            SharedServerAddress.write(data, for: key)
        }
    }

    static func interaction(id: String, portrait: SharePortrait) throws -> INInteraction? {
        guard let data = try portrait.image() else { return nil }
        let intent = INSendMessageIntent(recipients: nil, outgoingMessageType: .outgoingMessageText,
            content: nil, speakableGroupName: INSpeakableString(spokenPhrase: portrait.name),
            conversationIdentifier: id, serviceName: nil, sender: nil, attachments: nil)
        intent.setImage(INImage(imageData: data), forParameterNamed: \.speakableGroupName)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.groupIdentifier = id
        return interaction
    }

    static func donate(home: URL, owner: ConversationOwner) async {
        if case .ticket = owner { return }
        guard SharedServerAddress.read() == home else { return }
        let id = identifier(home: home, owner: owner)
        guard let portrait = portraits()[id] else { return }
        do {
            guard let interaction = try interaction(id: id, portrait: portrait) else { return }
            try await interaction.donate()
            log.info("Donated a share suggestion")
        } catch { log.error("Could not donate a share suggestion: \(error.localizedDescription)") }
    }
}
#endif
