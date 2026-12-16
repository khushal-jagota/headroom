import SwiftUI

struct ReviewChiefMessage: View {
    let isActive: Bool
    @Environment(AppStore.self) private var store
    @State private var message = ReviewChiefMessageModel()

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            ConversationComposer(model: message.composer, owner: .chief, reviewReply: true,
                placeholder: "Message Chief…", sendReply: {
                    let shown = message.error
                    Task { if await message.send() { Haptics.play(.success) } else { Haptics.playError(shown: shown, now: message.error) } }
                },
                replySendDisabled: message.sendBlocked, statusNote: message.note)
                .disabled(message.busy)
            if let error = message.storageError ?? message.error {
                Text(error).textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error)
            }
            if message.storageError != nil {
                Button("Retry") { message.refreshAttempt() }
                    .frame(minHeight: 44)
            } else if message.canRetrySend {
                Button("Retry send") { Haptics.play(.tap); message.retrySend() }
                    .frame(minHeight: 44)
            }
        }
        .accessibilityIdentifier("review.chief")
        .task(id: "\(store.baseURL)|\(isActive)") {
            guard isActive else { return }
            message.restore(api: store.client)
        }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            guard isActive else { return }
            message.refreshAttempt()
        }
    }
}
