import SwiftUI

/// A message card: one conversation's unread run, with Reply and Mark read docked below.
/// The read and reply logic is ReviewMessageDecision's.
struct ReviewMessageCard: View {
    let item: ReviewItem
    let isActive: Bool
    /// Owned by the session so the next message can be read ahead, like proposals.
    let decision: ReviewMessageDecision
    /// The server's reason for refusing this card's latest reply or Mark read.
    let refusal: String?
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    let onResolve: (_ replyThrough: Int?, _ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @State private var actions = ReviewMessageActions()
    private var live: ReviewItem { store.reviewMessageFacts(item) }

    var body: some View {
        ReviewCardFrame(title: item.title, recap: item.recap, motion: motion, locked: actions.locks(decision), onSkip: onSkip) {
            VStack(alignment: .leading, spacing: 14) {
                // A refused reply shows its reason in its composer; a refused Mark read here.
                if let refusal, decision.attempt?.state != .failed {
                    ReviewInlineNote(tone: .refused, title: "Refused", text: refusal)
                }
                if decision.loaded {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("Message").textSelection(.enabled).panelsScaledFont(size: 13, weight: .semibold).foregroundStyle(PanelsTheme.Web.secondary)
                        ForEach(decision.events) { event in
                            if event.id != decision.events.first?.id { Rectangle().fill(PanelsTheme.lift.opacity(0.14)).frame(width: 32, height: 1) }
                            ReviewMessageContent(pieces: event.payload.pieces, conversationID: item.conversationId ?? "", dock: .reviewMessage(itemID: item.id))
                                .accessibilityIdentifier("review.message.\(event.sequence)")
                        }
                        if decision.events.isEmpty { Text("These messages have been read.").textSelection(.enabled).foregroundStyle(PanelsTheme.Web.tertiary) }
                        if !live.addressCurrent {
                            Text("Historical conversation · read only").textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.tertiary)
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(DecisionForegroundFade())
                    .background(PanelsTheme.Web.surface2, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
                } else if decision.error == nil, decision.windowBound == nil { ScreenLoadingView(title: "messages") }
                if let error = decision.error {
                    Text(error).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error)
                    if !decision.loaded { Button("Try again") { Task { await decision.load(item: live, api: store.client) } }.panelsScaledFont(size: 13) }
                }
            }
        } dock: {
            ReviewMessageDock(item: item, isActive: isActive, decision: decision, actions: actions, onSkip: { onSkip(nil) }, onResolve: onResolve)
        }
        .onChange(of: isActive && decision.loaded ? decision.through : nil, initial: true) { _, through in
            if let through { decision.present(through: through) }
        }
        // Read again as the card is shown. A reply can only cover the run that was
        // on screen when the owner tapped Send.
        .task(id: "\(isActive):\(store.connectionSession)") {
            guard isActive else { return }
            await decision.load(item: live, api: store.client, shownAt: .now)
            guard !Task.isCancelled else { return }
            if let through = decision.acceptedReplyThrough {
                actions.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() }
            } else if decision.loaded, decision.events.isEmpty, decision.composer.draft.isEmpty,
                      decision.composer.attachments.isEmpty, decision.attempt?.state != .failed {
                actions.finish(onResolve: onResolve)
            }
        }
    }
}

extension AppStore {
    /// The view's current facts for a message card. The card reads its run again when
    /// shown, keeping the read-ahead run on screen meanwhile.
    func reviewMessageFacts(_ item: ReviewItem) -> ReviewItem {
        var current = review?.items.first { $0.id == item.id } ?? item
        // The owner reference distinguishes a replaced or cleared conversation from missing data.
        if let owner = item.owner, let reference = currentConversationID(owner) {
            current.addressCurrent = reference == item.conversationId
        }
        return current
    }
}

/// One screen's reply and Mark read on a message card. The card and an artifact opened from
/// it each own one on the card's shared ReviewMessageDecision, so a covered card never
/// finishes for the screen on top.
@MainActor @Observable final class ReviewMessageActions {
    var capturing = false
    private(set) var finished = false
    func locks(_ decision: ReviewMessageDecision) -> Bool { decision.busy || capturing || finished }

    func markRead(_ decision: ReviewMessageDecision, onResolve: @escaping (Int?, (() -> Void)?) -> Void) {
        Haptics.play(.press); Haptics.prepare(.success)
        let shown = decision.error
        Task {
            if await decision.markRead() { Haptics.play(.success); finish(onResolve: onResolve) }
            else { Haptics.playError(shown: shown, now: decision.error) }
        }
    }
    func send(_ decision: ReviewMessageDecision, destinationIsCurrent: @escaping () -> Bool,
              onResolve: @escaping (Int?, (() -> Void)?) -> Void) {
        guard !finished else { return }
        decision.send(destinationIsCurrent: destinationIsCurrent) { through in
            self.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() }
        }
    }
    /// A reply is saved. `clearDraft` runs once the exit completes, so the composer keeps
    /// its geometry until then.
    func finishReply(through: Int, onResolve: (Int?, (() -> Void)?) -> Void, clearDraft: @escaping () -> Void) {
        guard !finished else { return }
        Haptics.play(.success)
        finish(onResolve: onResolve, replyThrough: through, afterExit: clearDraft)
    }
    func finish(onResolve: (Int?, (() -> Void)?) -> Void, replyThrough: Int? = nil, afterExit: (() -> Void)? = nil) {
        guard !finished else { return }
        finished = true
        onResolve(replyThrough, afterExit)
    }
}

/// The message's dock: the `Reply…` composer with its inline send, then Skip and Mark read.
/// The card and an artifact opened from it each mount one on the card's shared
/// ReviewMessageDecision, so a reply typed in either is the same draft.
struct ReviewMessageDock: View {
    let item: ReviewItem
    let isActive: Bool
    let decision: ReviewMessageDecision
    let actions: ReviewMessageActions
    /// Off where the run on screen is one that no screen showed.
    var markReadAllowed = true
    let onSkip: () -> Void
    let onResolve: (Int?, (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    private var live: ReviewItem { store.reviewMessageFacts(item) }

    var body: some View {
        ReviewDock {
            if live.addressCurrent, let owner = item.owner {
                let attempt = decision.attempt
                let server = store.baseURL
                ConversationComposer(model: decision.composer, owner: owner, reviewReply: true, placeholder: "Reply…",
                                     sendReply: {
                                         actions.send(decision, destinationIsCurrent: {
                                             store.baseURL == server && store.reviewMessageFacts(item).addressCurrent
                                         }, onResolve: onResolve)
                                     }, replySendError: decision.sendError, statusNote: attempt?.state == .failed ? attempt?.note : nil,
                                     retryReply: attempt?.state == .failed, onCaptureChanged: { actions.capturing = $0 })
                    .disabled(!decision.loaded || decision.events.isEmpty || decision.busy || actions.finished
                              || decision.accepted)
                ReviewButtonRow {
                    skipButton
                    Button("Mark read") { actions.markRead(decision, onResolve: onResolve) }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.markRead")
                        .disabled(!markReadAllowed || decision.markReadThrough == 0 || decision.busy || actions.capturing || actions.finished)
                }
            } else {
                skipButton
            }
        }
        .onChange(of: live.addressCurrent, initial: true) { _, current in decision.updateAddressCurrent(current) }
        // A reply the server refuses after it was sent; a refused reply that loads with the
        // card stays silent.
        .onChange(of: decision.attempt?.state) { old, state in
            guard isActive, old != nil, old != .failed, state == .failed else { return }
            Haptics.play(.error)
        }
        .onChange(of: decision.sendError) { _, error in if isActive, error != nil { Haptics.play(.error) } }
        .onChange(of: decision.acceptedReplyThrough) { _, through in
            if isActive, let through { actions.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() } }
        }
    }

    private var skipButton: some View {
        Button("Skip") { Haptics.play(.tap); onSkip() }
            .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.skip")
            .disabled(actions.locks(decision))
    }
}

private struct ReviewMessageContent: View {
    let pieces: [ReviewMessageEvent.Piece]
    let conversationID: String
    let dock: ArtifactDock
    @Environment(AppStore.self) private var store
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            ForEach(Array(pieces.enumerated()), id: \.offset) { _, piece in
                if let text = piece.text {
                    PanelsMarkdown(source: text, baseURL: store.baseURL)
                } else if let id = piece.storedFileId,
                          let url = try? store.client.url("/api/conversation/conversations/\(conversationID)/files/\(id)") {
                    if piece.piece == "image" {
                        AsyncImage(url: url) { image in image.resizable().scaledToFit() } placeholder: { RingSpinner() }
                            .accessibilityLabel(piece.fileName ?? "Message image")
                    } else { Link(piece.fileName ?? "File", destination: url).systemCopyText(piece.fileName ?? url.lastPathComponent) }
                }
            }
        }
        .reviewArtifactLinks(dock: dock)
    }
}
