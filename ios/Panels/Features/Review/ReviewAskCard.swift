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
    @Environment(\.openRoute) private var openRoute

    var body: some View {
        ReviewCardFrame(title: item.title, recap: item.recap, motion: motion, locked: finished || decision.preparing, onSkip: onSkip,
                        refresh: { await load() }) {
            if let request = item.keyRequest {
                ConversationCredentialCard(request: request, drafts: decision.credentialDrafts, readOnly: false,
                                           requester: "From \(item.title)")
            } else if decision.foundNoAsk {
                // Large credential requests can exceed the Review queue's inline body limit.
                if let owner = item.owner, let id = item.conversationId {
                    Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                        .buttonStyle(ReviewButtonStyle())
                }
            } else {
                AgentAskForm(decision: decision, refusal: refusal, review: true,
                             current: { !finished && isActive }, reload: load, resolved: finish)
                    .modifier(DecisionForegroundFade())
            }
        } dock: {
            ReviewDock {
                ReviewButtonRow {
                    Button("Skip") { Haptics.play(.tap); onSkip(nil) }
                        .buttonStyle(ReviewButtonStyle()).disabled(finished || decision.preparing).accessibilityIdentifier("review.skip")
                    if item.keyRequest == nil, decision.permission == nil, decision.userInput != nil {
                        Button("Send answer") {
                            Task {
                                let shown = decision.error
                                if await decision.sendAnswer(api: store.client, current: { isActive && !finished }) { finish() }
                                else { Haptics.playError(shown: shown, now: decision.error) }
                            }
                        }
                        .buttonStyle(ReviewButtonStyle(primary: true)).disabled(finished || !decision.available || !decision.complete)
                        .accessibilityIdentifier("review.ask.send")
                    }
                }
            }
        }
        .task(id: "\(isActive):\(store.connectionSession):\(item.pendingAsk?.askIdentity ?? "")") {
            if isActive { await load() }
        }
        .onDisappear { decision.credentialDrafts.clearSecrets() }
    }

    private func load() async {
        await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        Haptics.play(.success)
        onResolve(nil)
    }
}

/// The same offered choices and question editors appear in Review and in the chat.
struct AgentAskForm: View {
    let decision: ReviewAskDecision
    var refusal: String? = nil
    var review = false
    var messageDraft: ConversationModel?
    let current: () -> Bool
    let reload: () async -> Void
    let resolved: () -> Void
    @Environment(AppStore.self) private var store

    private var from: String {
        switch decision.owner {
        case .ticket: "the Worker"
        case .manager: "the Manager"
        default: "the Chief"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if decision.state?.waiting == true {
                HStack(spacing: 6) {
                    Text(decision.permission == nil ? "Question" : "Permission ask")
                        .fontWeight(.semibold).foregroundStyle(PanelsTheme.Web.secondary)
                    if review { Text("· From \(from)").foregroundStyle(PanelsTheme.Web.tertiary) }
                }.panelsScaledFont(size: 13, weight: .medium)

                if decision.deliveryUncertain {
                    Text("Delivery is uncertain. Retry checks the receipt before sending the same answer.")
                    Button(decision.retryTitle) {
                        guard current() else { return }
                        Task { await decision.retry(api: store.client) }
                    }.buttonStyle(ReviewButtonStyle())
                } else if let permission = decision.permission {
                    permissionView(permission)
                } else if let input = decision.userInput {
                    ForEach(input.questions, id: \.questionId) { question in
                        questionView(question)
                    }
                    if !review {
                        Button("Send answer", action: sendAnswer)
                            .buttonStyle(ReviewButtonStyle(primary: true))
                            .disabled(!decision.complete)
                            .accessibilityIdentifier("chat.ask.send")
                    }
                }
            } else if decision.error == nil {
                ProgressView("Loading request")
            }
            if let note = decision.feedback ?? (decision.deliveryUncertain ? nil : refusal) {
                Text(note).textSelection(.enabled).panelsScaledFont(size: 13)
                    .foregroundStyle(decision.saved ? PanelsTheme.Web.secondary : PanelsTheme.Web.error)
                if !decision.loaded {
                    Button("Try again") { Task { await reload() } }.frame(minHeight: 44)
                }
            }
        }
        .disabled(decision.loaded && ((!decision.available && !decision.deliveryUncertain) || !current()))
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PanelsTheme.Web.cardFill, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            decision.refreshOperation()
        }
    }

    @ViewBuilder private func permissionView(_ permission: ReviewAskState.Permission) -> some View {
        Text(permission.title).textSelection(.enabled).panelsScaledFont(size: 15, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
            .fixedSize(horizontal: false, vertical: true)
        if let detail = permission.detail, !detail.isEmpty {
            Text(detail).font(.system(size: 12.5, design: .monospaced)).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier("review.ask.detail")
        }
        if permission.options.isEmpty {
            Text("The agent offered no answers. Stop the turn to cancel this request.")
                .foregroundStyle(PanelsTheme.Web.secondary)
            if review, let owner = decision.owner, let id = decision.conversationID {
                Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                    .buttonStyle(ReviewButtonStyle())
            }
        }
        ForEach(permission.orderedOptions, id: \.optionId) { option in
            Button {
                guard current() else { return }
                let shown = decision.error
                if decision.answerPermission(option, askID: permission.askId, api: store.client) { resolved() }
                else { Haptics.playError(shown: shown, now: decision.error) }
            } label: {
                Text(option.label).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            }
            .buttonStyle(ReviewButtonStyle(primary: option.optionKind == "allow_once"))
            .accessibilityIdentifier(option.optionKind == "allow_once" ? "review.ask.approve" : "review.ask.option.\(option.optionId)")
        }
    }

    @Environment(\.openRoute) private var openRoute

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
                .accessibilityAddTraits(chosen ? .isSelected : [])
                .accessibilityIdentifier("review.ask.option.\(option.label)")
                .systemCopyText([option.label, option.description].compactMap { $0 }.joined(separator: "\n"))
            }
            if let editor = decision.editors[question.questionId], let owner = decision.owner {
                if let messageDraft, !messageDraft.preparingPhoto,
                   !messageDraft.draft.isEmpty || !messageDraft.attachments.isEmpty,
                   editor.draft.isEmpty, editor.attachments.isEmpty,
                   decision.userInput?.questions.first(where: { $0.takesWords }) == question {
                    Button("Copy message draft into answer") {
                        editor.draft = messageDraft.draft
                        editor.attachments = messageDraft.attachments
                        decision.wordsChanged(in: question)
                    }.frame(minHeight: 44)
                }
                ConversationComposer(model: editor, owner: owner, reviewReply: true,
                                     placeholder: question.options.isEmpty ? "Type your answer…" : "Or answer in your own words…",
                                     sendReply: sendAnswer, replySendDisabled: !decision.complete, answeringQuestion: true)
                    .onChange(of: editor.draft) { _, _ in decision.wordsChanged(in: question) }
                    .onChange(of: editor.attachments) { _, _ in decision.wordsChanged(in: question) }
            } else {
                Text(question.multiSelect ? "Choose one or more listed answers." : "Choose one listed answer.")
                    .panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.secondary)
            }
        }
    }

    private func sendAnswer() {
        Task {
            let shown = decision.error
            if await decision.sendAnswer(api: store.client, current: current) { resolved() }
            else { Haptics.playError(shown: shown, now: decision.error) }
        }
    }
}

/// Stay in the transcript even when the request body is deferred or outside the current page.
struct ConversationAskCard: View {
    let request: ConversationStatus.RequestIdentity
    let id: String
    let owner: ConversationOwner
    let model: ConversationModel
    @Environment(AppStore.self) private var store
    @State private var decision = ReviewAskDecision()

    private func current() -> Bool {
        model.conversationID == id && model.status?.requests.contains(request) == true
    }

    private func load() async {
        guard current() else { return }
        await decision.loadChat(request, id: id, owner: owner, api: store.client)
    }

    var body: some View {
        AgentAskForm(decision: decision, messageDraft: model, current: current, reload: load, resolved: { Haptics.play(.success) })
            .task { await load() }
    }
}
