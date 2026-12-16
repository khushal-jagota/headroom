import SwiftUI

/// An ask card: a worker's question, answered with Send answer, or a permission ask,
/// answered with one of its own options. The answer is saved in the outbox and the card
/// leaves at once. A key request shows the form Chat shows, which saves and declines
/// straight to the server. An ask answered elsewhere leaves when the queue drops it.
struct ReviewAskCard: View {
    let item: ReviewItem
    let isActive: Bool
    @Bindable var decision: ReviewAskDecision
    let refusal: String?
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @State private var finished = false
    private var from: String {
        switch item.ownerKind { case "ticket": "the Worker"; case "manager": "the Manager"; default: "the Chief" }
    }

    var body: some View {
        ReviewCardFrame(title: item.title, recap: item.recap, motion: motion, locked: finished, onSkip: onSkip,
                        refresh: { await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt) }) {
            VStack(alignment: .leading, spacing: 14) {
                // The view names a key request only while no turn's ask is open.
                if let request = item.keyRequest {
                    ConversationCredentialCard(request: request, drafts: decision.credentialDrafts, readOnly: false,
                                               requester: "From \(item.title)")
                } else if let permission = decision.permission {
                    askCard(label: "Permission ask") {
                        Text(permission.title).textSelection(.enabled).panelsScaledFont(size: 15, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                            .fixedSize(horizontal: false, vertical: true)
                        if let detail = permission.detail, !detail.isEmpty {
                            ScrollView(.horizontal) {
                                Text(detail).font(.system(size: 12.5, design: .monospaced)).textSelection(.enabled)
                                    .padding(12).fixedSize(horizontal: true, vertical: false)
                            }
                            .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: 8))
                            .accessibilityIdentifier("review.ask.detail")
                        }
                        ForEach(permission.options, id: \.optionId) { option in
                            Button { answer(option) } label: {
                                Text(option.label).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                            }
                            .buttonStyle(ReviewButtonStyle(primary: option.optionKind == "allow_once"))
                            .disabled(finished || !decision.available)
                            .accessibilityIdentifier(option.optionKind == "allow_once" ? "review.ask.approve" : "review.ask.option.\(option.optionId)")
                        }
                    }
                } else if let input = decision.userInput {
                    askCard(label: "Question") {
                        ForEach(input.questions, id: \.questionId) { question in
                            questionView(question)
                        }
                    }
                } else if decision.foundNoAsk {
                    Text("\(from.prefix(1).uppercased() + from.dropFirst()) waits on you. Open the conversation to see what it asks.")
                        .textSelection(.enabled).panelsScaledFont(size: 13.5).foregroundStyle(PanelsTheme.Web.secondary)
                } else if decision.error == nil {
                    ScreenLoadingView(title: "question")
                }
                if item.keyRequest == nil, let error = decision.error ?? refusal {
                    Text(error).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error)
                    if !decision.loaded { Button("Try again") { Task { await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt) } }.panelsScaledFont(size: 13) }
                }
            }
        } dock: {
            ReviewDock {
                // Words go in the app's shared composer; its send answers, like Send answer.
                if item.keyRequest == nil, let question = decision.wordsQuestion, let owner = item.owner {
                    ConversationComposer(model: decision.composer, owner: owner, reviewReply: true,
                                         placeholder: question.options.isEmpty ? "Type your answer…" : "Or answer in your own words…",
                                         sendReply: { _ = sendAnswer() }, attaches: false)
                        .disabled(finished || !decision.available)
                }
                ReviewButtonRow {
                    Button("Skip") { Haptics.play(.tap); onSkip(nil) }
                        .buttonStyle(ReviewButtonStyle()).disabled(finished).accessibilityIdentifier("review.skip")
                    if item.keyRequest == nil && decision.permission == nil && !decision.foundNoAsk {
                        Button("Send answer") { sendAnswer() }
                            .buttonStyle(ReviewButtonStyle(primary: true)).disabled(finished || !decision.available || !decision.complete)
                            .accessibilityIdentifier("review.ask.send")
                    }
                }
            }
        }
        .task(id: "\(isActive):\(store.connectionSession)") {
            guard isActive else { return }
            await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt)
        }
        .onDisappear { decision.credentialDrafts.clearSecrets() }
        .onChange(of: decision.composer.draft) { _, _ in decision.wordsChanged() }
    }

    private func askCard<Content: View>(label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Text(label).textSelection(.enabled).fontWeight(.semibold).foregroundStyle(PanelsTheme.Web.secondary)
                Text("· From \(from)").textSelection(.enabled).foregroundStyle(PanelsTheme.Web.tertiary)
            }.panelsScaledFont(size: 13, weight: .medium)
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(DecisionForegroundFade())
        .background(PanelsTheme.Web.cardFill, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
    }

    @ViewBuilder private func questionView(_ question: ReviewAskState.Question) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let header = question.header, !header.isEmpty {
                Text(header).textSelection(.enabled).panelsScaledFont(size: 12.5).foregroundStyle(PanelsTheme.Web.tertiary)
            }
            Text(question.question).textSelection(.enabled).panelsScaledFont(size: 15, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 4)
            ForEach(question.options, id: \.label) { option in
                let chosen = (decision.selected[question.questionId] ?? []).contains(option.label)
                Button { Haptics.play(.selection); decision.toggle(option.label, in: question) } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: question.multiSelect ? (chosen ? "checkmark.square.fill" : "square") : (chosen ? "largecircle.fill.circle" : "circle"))
                            .foregroundStyle(chosen ? PanelsTheme.accent : PanelsTheme.Web.tertiary)
                            .padding(.top, 1)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).panelsScaledFont(size: 13.5, weight: .semibold).foregroundStyle(PanelsTheme.Web.strong)
                            if let description = option.description, !description.isEmpty {
                                Text(description).panelsScaledFont(size: 12.5).foregroundStyle(PanelsTheme.Web.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 13).padding(.vertical, 11)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .background(chosen ? PanelsTheme.accentSurface : PanelsTheme.Web.surface2, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(chosen ? PanelsTheme.accent.opacity(0.48) : Color.clear, lineWidth: 1))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(finished || !decision.available)
                .accessibilityAddTraits(chosen ? .isSelected : [])
                .accessibilityIdentifier("review.ask.option.\(option.label)")
                .systemCopyText([option.label, option.description].compactMap { $0 }.joined(separator: "\n"))
            }
        }
    }

    @discardableResult private func sendAnswer() -> Bool {
        let shown = decision.error
        guard decision.sendAnswer(item: item, api: store.client) else { Haptics.playError(shown: shown, now: decision.error); return false }
        Haptics.play(.success); finish()
        return true
    }
    private func answer(_ option: ReviewAskState.PermissionOption) {
        let shown = decision.error
        if decision.answerPermission(option, item: item, api: store.client) { Haptics.play(.success); finish() }
        else { Haptics.playError(shown: shown, now: decision.error) }
    }
    private func finish() {
        guard !finished else { return }
        finished = true
        onResolve(nil)
    }
}
