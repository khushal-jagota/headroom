import Foundation
import Observation

/// One share: what came in, where it goes, and the send.
@MainActor @Observable final class ShareModel {
    enum Destination: Hashable { case chief, manager(ShareManager) }
    enum Phase: Equatable { case preparing, ready, sending, failed(String) }

    let client: ShareClient?
    var items: [ShareItem] = []
    var message = ""
    var managers: [ShareManager] = []
    var managersError: String?
    var destination: Destination = .chief { didSet { if destination != oldValue { resetDelivery() } } }
    private(set) var phase: Phase = .preparing
    /// One identity for this message at this destination, so Try Again cannot send it twice.
    private var senderMessageID = UUID().uuidString
    private var sentAt = Date()
    private var uploads: [String: String] = [:]
    @ObservationIgnored private let finish: () -> Void

    init(serverURL: URL?, finish: @escaping () -> Void) {
        client = serverURL.map { ShareClient(baseURL: $0) }
        self.finish = finish
    }

    var canSend: Bool {
        guard client != nil, phase != .preparing, phase != .sending else { return false }
        return !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || items.contains { $0.error == nil }
    }

    func load(_ providers: [NSItemProvider]) async {
        guard let client else { return }
        async let loadedManagers = client.activeManagers()
        items = await ShareItems.load(providers)
        do { managers = try await loadedManagers }
        catch { managersError = "Managers could not load. You can still send to the Chief." }
        phase = .ready
    }

    func send() async {
        guard canSend, let client else { return }
        phase = .sending
        let owner: ConversationOwner, destinationID: String
        switch destination {
        case .chief: owner = .chief; destinationID = "chief"
        case .manager(let manager): owner = .manager(manager.id); destinationID = manager.id
        }
        let included = items.filter { $0.error == nil }
        let text = ([message.trimmingCharacters(in: .whitespacesAndNewlines)] + included.compactMap(\.text))
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        do {
            // Finished uploads are kept even when a later one fails.
            var finished = uploads
            let pieces: [ConversationSend.Piece]
            do {
                pieces = try await client.resolveVideos(included.compactMap(\.piece),
                    destination: VideoUploadDestination(kind: owner == .chief ? "chief" : "manager", id: destinationID, expectedConversationId: nil),
                    uploads: &finished)
                uploads = finished
            } catch { uploads = finished; throw error }
            let content = (text.isEmpty ? [] : [ConversationSend.Piece(text: text)]) + pieces
            let delivery = try await client.sendConversation(owner, message: ConversationSend(conversationId: nil, content: content,
                senderMessageId: senderMessageID, sentAtUnixMilliseconds: Int64(sentAt.timeIntervalSince1970 * 1000)))
            switch delivery.fate {
            case "refused":
                phase = .failed("Not delivered: " + ConversationDelivery.refusalText(delivery.refusalReason) + ".")
                resetDelivery()
            case "suppressed":
                phase = .failed("Not delivered: " + (delivery.reason ?? "no longer applicable") + ".")
                resetDelivery()
            default:
                ShareFiles.clear()
                finish()
            }
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    /// A refused message, or one for another destination, is a new message.
    private func resetDelivery() {
        senderMessageID = UUID().uuidString
        sentAt = Date()
        uploads = [:]
    }
}
