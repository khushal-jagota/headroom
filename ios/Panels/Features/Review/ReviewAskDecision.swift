import Foundation
import Observation

extension APIClient {
    func reviewAsk(_ conversationID: String) async throws -> ReviewAskState {
        try await get("/api/conversation/conversations/\(conversationID)")
    }
    /// The last read of this conversation saved on the phone, with when it was saved.
    @MainActor func savedReviewAsk(_ conversationID: String) -> (value: ReviewAskState, saved: Date)? {
        cachedRead("/api/conversation/conversations/\(conversationID)")
    }
}

/// One ask card. The answer is saved in the outbox and the card leaves at once. Otherwise it
/// leaves only when the queue drops it, never because its read finds no ask.
@MainActor @Observable final class ReviewAskDecision {
    private(set) var state: ReviewAskState?
    /// Read live, or from the phone's saved copy while the server cannot be reached.
    private(set) var loaded = false
    var error: String?
    /// Chosen labels per question.
    private(set) var selected: [String: [String]] = [:]
    private(set) var editors: [String: ConversationModel] = [:]
    private(set) var preparing = false
    private(set) var owner: ConversationOwner?
    private(set) var conversationID: String?
    private var waitingSince: Double?
    private var server: String?
    private(set) var operation: OutgoingStore.Summary?
    var saved: Bool { operation.map { !$0.refused } ?? false }
    var deliveryUncertain: Bool { operation?.gaveUp == true && operation?.attempted == true }
    var retryTitle: String {
        guard let server, let operation, let answer = Outbox.shared.work(server, id: operation.id)?.askAnswer,
              case .permission = answer.request, let label = answer.questions.first?.labels.first else { return "Retry saved answer" }
        return "Retry “\(label)”"
    }

    func retry(api: APIClient) async {
        guard deliveryUncertain, let operation, server == LocalStore.server(api.baseURL) else { return }
        _ = await Outbox.shared.retry(operation.id, api: api)
        refreshOperation()
    }

    var feedback: String? {
        if let error { return error }
        if deliveryUncertain { return nil }
        guard let operation else { return nil }
        if operation.refused { return operation.note }
        return operation.state == "sent" ? "Answer received by the server." : "Answer saved on this iPhone. Waiting for delivery."
    }

    func refreshOperation() {
        guard let server, let conversationID, let id = state?.askIdentity else { operation = nil; return }
        operation = try? LocalStore.shared.outgoing.summaries(server: server, conversationID: conversationID)
            .last { $0.askID == id }
    }

    private func draftKey(_ questionID: String) -> String {
        let parts = [conversationID ?? "", userInput?.requestId ?? "", questionID]
        return "answer:" + parts.map { "\($0.utf8.count):\($0)" }.joined()
    }

    private var choicesKey: String { draftKey("") + ":choices" }

    private func saveChoices() {
        guard let server, let bytes = try? JSONEncoder().encode(selected) else { return }
        LocalStore.shared.saveDraft(String(decoding: bytes, as: UTF8.self), server: server, id: choicesKey)
    }

    private func restoreChoices() {
        guard let server, let input = userInput,
              let saved = LocalStore.shared.draft(server: server, id: choicesKey),
              let choices = try? JSONDecoder().decode([String: [String]].self, from: Data(saved.utf8)) else { return }
        for question in input.questions {
            let labels = choices[question.questionId] ?? []
            let valid = labels.filter { label in question.options.contains { $0.label == label } }
            selected[question.questionId] = question.multiSelect ? valid : Array(valid.prefix(1))
        }
    }

    /// Only the current turn can authorize the actions in a transcript row.
    func loadChat(_ request: ConversationStatus.RequestIdentity, id: String, owner: ConversationOwner, api: APIClient) async {
        self.owner = owner
        conversationID = id
        server = LocalStore.server(api.baseURL)
        error = nil
        do {
            let read = try await api.reviewAsk(id)
            guard !Task.isCancelled else { return }
            guard let match = read.matching(request) else {
                state = nil
                loaded = false
                error = "This request is no longer current. Refresh the conversation."
                return
            }
            accept(match, knownAt: .now, api: api)
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    /// Values typed into a key request on this card. Memory only.
    let credentialDrafts = CredentialRequestDrafts()
    private var loading = false

    var permission: ReviewAskState.Permission? { state?.pendingPermissionAsk }
    var userInput: ReviewAskState.UserInput? { state?.pendingUserInput }
    /// Read, and the read holds no question and no permission ask.
    var foundNoAsk: Bool { loaded && permission == nil && userInput == nil }
    /// The executor still stops on this ask, as the web's executorAnswerAvailable reads it.
    /// An ask taken from the view counts only while that view is recent.
    var available: Bool {
        !saved && !deliveryUncertain && !preparing && state?.isRunning == true && state?.waiting == true && windowFreshAt.map { Self.windowAskCurrent(viewFreshAt: $0, now: .now) } ?? true
    }
    /// The view's ask stands in for a read only while the view's last fresh snapshot is recent.
    static func windowAskCurrent(viewFreshAt: Date?, now: Date) -> Bool {
        viewFreshAt.map { now.timeIntervalSince($0) <= DisplayCacheConfiguration.pendingAskMaximumAge } ?? false
    }
    /// When the view behind the shown ask was fresh; nil when the ask came from a read.
    private var windowFreshAt: Date?

    func load(item: ReviewItem, api: APIClient, viewFreshAt: Date?, now: Date = .now) async {
        guard let id = item.conversationId, !loading else { return }
        dropStaleWindowAsk(now: now)
        owner = item.owner
        conversationID = id
        server = LocalStore.server(api.baseURL)
        waitingSince = item.waitingSince
        for editor in editors.values { editor.reloadDraft() }
        restoreChoices()
        if state == nil, let saved = api.savedReviewAsk(id) { accept(saved.value, knownAt: saved.saved, api: api) }
        // The view's ask stands in only for a read that predates it: with no read, or a read
        // made before the ask was raised. A later read already knows whether it still waits.
        if let windowAsk = item.pendingAsk, windowAsk.askIdentity != state?.askIdentity,
           Self.windowAskCurrent(viewFreshAt: viewFreshAt, now: now) {
            // An ask with no raised time is never newer than a read.
            let raised = item.waitingSince == ReviewItem.unknownAskTime ? .distantPast : Date(timeIntervalSince1970: item.waitingSince)
            if stateKnownAt.map({ $0 < raised }) ?? true { accept(windowAsk, knownAt: raised, api: api); windowFreshAt = viewFreshAt }
        }
        loading = true; defer { loading = false }
        do {
            let read = try await api.reviewAsk(id)
            guard !Task.isCancelled else { return }
            accept(read, knownAt: .now, api: api)
            error = nil
        } catch {
            // Offline the saved copy stays; the answer is saved and sent when the server answers.
            guard !Task.isCancelled else { return }
            if state == nil { self.error = error.localizedDescription }
        }
    }
    /// When the shown ask was known to wait: a read's time, or the view's ask's raised time.
    private var stateKnownAt: Date?
    /// An ask taken from a view that has since grown old waits for the connection.
    @discardableResult private func dropStaleWindowAsk(now: Date) -> Bool {
        guard let windowFreshAt, !Self.windowAskCurrent(viewFreshAt: windowFreshAt, now: now) else { return false }
        state = nil; stateKnownAt = nil; self.windowFreshAt = nil; loaded = false
        return true
    }
    private func accept(_ read: ReviewAskState, knownAt: Date, api: APIClient) {
        let changed = state?.pendingUserInput != read.pendingUserInput
        state = read
        stateKnownAt = knownAt
        windowFreshAt = nil
        loaded = true
        refreshOperation()
        if changed {
            selected = [:]
            editors = [:]
            restoreChoices()
            if let owner, let userInput {
                for question in userInput.questions where question.takesWords {
                    let editor = ConversationModel()
                    editor.restore(owner: owner, api: api, draftID: draftKey(question.questionId), savedWork: [], recoverConversationID: false)
                    editors[question.questionId] = editor
                }
            }
        }
    }

    func toggle(_ label: String, in question: ReviewAskState.Question) {
        guard available, userInput?.questions.contains(question) == true,
              question.options.contains(where: { $0.label == label }) else { return }
        let current = selected[question.questionId] ?? []
        if question.multiSelect {
            selected[question.questionId] = current.contains(label) ? current.filter { $0 != label } : current + [label]
        } else {
            selected[question.questionId] = [label]
            editors[question.questionId]?.draft = ""
            editors[question.questionId]?.attachments = []
        }
        saveChoices()
    }

    func wordsChanged(in question: ReviewAskState.Question) {
        guard !question.multiSelect, let editor = editors[question.questionId],
              !editor.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !editor.attachments.isEmpty else { return }
        guard selected[question.questionId]?.isEmpty == false else { return }
        selected[question.questionId] = []
        saveChoices()
    }

    func answers(for question: ReviewAskState.Question) -> [String] {
        let chosen = selected[question.questionId] ?? []
        let own = editors[question.questionId]?.draft.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if own.isEmpty { return chosen }
        return question.multiSelect ? chosen + [own] : [own]
    }

    var complete: Bool {
        guard let questions = userInput?.questions, !questions.isEmpty else { return false }
        return questions.allSatisfy { question in
            let editor = editors[question.questionId]
            let values = answers(for: question)
            guard editor?.preparingPhoto != true, editor?.failedAttachment == nil,
                  question.multiSelect || values.count <= 1 else { return false }
            if !question.allowOther {
                return !values.isEmpty && values.allSatisfy { value in question.options.contains { $0.label == value } }
            }
            return !values.isEmpty || editor?.attachments.isEmpty == false
        }
    }

    func sendAnswer(api: APIClient, current: () -> Bool = { true }) async -> Bool {
        guard !dropStaleWindowAsk(now: .now), available, complete, let input = userInput,
              let id = conversationID, current() else { return false }
        preparing = true
        defer { preparing = false }
        var questions: [AskAnswer.Question] = []
        do {
            for question in input.questions {
                let editor = editors[question.questionId]
                let files = try await editor?.preparedContent().filter { $0.piece != "text" }
                let values = answers(for: question)
                questions.append(.init(id: question.questionId, prompt: question.question, answers: values, labels: values,
                                       attachments: files, draftID: editor == nil ? nil : draftKey(question.questionId)))
            }
        } catch {
            self.error = error.localizedDescription
            return false
        }
        guard !Task.isCancelled, !dropStaleWindowAsk(now: .now), current(), state?.isRunning == true,
              userInput == input, conversationID == id, complete, !saved,
              zip(input.questions, questions).allSatisfy({ original, prepared in
                  answers(for: original) == prepared.answers && editors[original.questionId]?.attachments == prepared.attachments
              }) else { return false }
        return enqueue(AskAnswer(conversationID: id, request: .userInput(requestID: input.requestId), questions: questions), api: api)
    }

    func answerPermission(_ option: ReviewAskState.PermissionOption, askID: String, api: APIClient, now: Date = .now) -> Bool {
        guard !dropStaleWindowAsk(now: now), available, let ask = permission, ask.askId == askID,
              ask.options.contains(option), let id = conversationID else { return false }
        let question = AskAnswer.Question(id: ask.askId, prompt: ask.title, answers: [option.optionId], labels: [option.label])
        return enqueue(AskAnswer(conversationID: id, request: .permission(askID: ask.askId, optionID: option.optionId), questions: [question]), api: api)
    }

    private func enqueue(_ answer: AskAnswer, api: APIClient) -> Bool {
        guard let owner, server == LocalStore.server(api.baseURL) else { return false }
        refreshOperation()
        guard !saved, !deliveryUncertain else { return false }
        do {
            try Outbox.shared.enqueueAskAnswer(answer, owner: owner, api: api,
                draftID: answer.request.id == userInput?.requestId ? choicesKey : nil, reviewAskWaitingSince: waitingSince)
            refreshOperation()
            error = nil
            return true
        } catch { self.error = "Couldn’t save this answer: \(error.localizedDescription)"; return false }
    }
}

extension ReviewAskState {
    func matching(_ request: ConversationStatus.RequestIdentity) -> Self? {
        guard isRunning else { return nil }
        switch request.kind {
        case "permission" where pendingPermissionAsk?.askId == request.requestId:
            return Self(isRunning: true, pendingPermissionAsk: pendingPermissionAsk, pendingUserInput: nil)
        case "user_input" where pendingUserInput?.requestId == request.requestId:
            return Self(isRunning: true, pendingPermissionAsk: nil, pendingUserInput: pendingUserInput)
        default: return nil
        }
    }
}
