import SwiftUI
import Observation

/// Both pieces of the Ticket decision share the exact proposal and saved note.
@MainActor @Observable final class TicketDecisionState {
    var scopeChange = DecisionScopeChange()
    var guidance = "" {
        didSet {
            guard !restoring, let server, let identity, guidance != oldValue else { return }
            LocalStore.shared.saveDraft(guidance, server: server, id: identity + ":guidance")
        }
    }
    var sheet: DecisionSheet?
    var busyAction: String?
    var error: String?
    var savedDecision: OutgoingStore.Summary?
    var snapshot: Snapshot?
    /// The note's pictures and files, kept beside its words under the same draft
    /// identity as Review's note for this proposal.
    let noteAttachments = ConversationModel()
    private var server: String?
    private var identity: String?
    /// The note's draft, the same one Review's note for this proposal uses.
    var noteDraftID: String? { identity.map { $0 + ":guidance" } }
    private var restoring = false
    /// True while the note's pictures and files are prepared for a decision, so an
    /// unrelated outbox change does not unlock the note meanwhile.
    private var preparing = false

    struct Snapshot {
        let presentation: TicketPresentation
        let proposal: TicketProposal
        let api: APIClient
        let guidance: DecisionGuidance?
        var server: String { LocalStore.server(api.baseURL) }
        var identity: String { DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal) }
        var label: String { presentation.manifest.fields.first { $0.id == proposal.field }?.label ?? proposal.field }
    }

    var pending: Bool {
        savedDecision.map { !$0.refused } ?? false
    }

    func load(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) {
        let nextServer = LocalStore.server(api.baseURL)
        let nextIdentity = DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
        if server != nextServer || identity != nextIdentity {
            scopeChange = DecisionScopeChange()
            restoring = true
            server = nextServer; identity = nextIdentity
            guidance = LocalStore.shared.draft(server: nextServer, id: nextIdentity + ":guidance") ?? ""
            noteAttachments.restore(owner: .ticket(presentation.ticket.id), api: api, draftID: nextIdentity + ":guidance", recoverConversationID: false)
            restoring = false
            busyAction = nil; error = nil; snapshot = nil; preparing = false
        }
        refresh(presentation: presentation, proposal: proposal)
    }

    /// Reads the note again as the page shows, since Review edits the same draft.
    func reloadNote() {
        guard let server, let identity else { return }
        let saved = LocalStore.shared.draft(server: server, id: identity + ":guidance") ?? ""
        if saved != guidance { restoring = true; guidance = saved; restoring = false }
        noteAttachments.reloadDraft()
    }

    func matches(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Bool {
        server == LocalStore.server(api.baseURL) && identity == DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
    }

    func refresh(presentation: TicketPresentation, proposal: TicketProposal) {
        guard let server else { return }
        let facts = (try? LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: presentation.ticket.id)) ?? []
        savedDecision = facts.last {
            $0.proposalField == proposal.field && $0.proposalID == proposal.proposalID && $0.proposalCreatedAt == proposal.createdAt
        }
        if !pending && !preparing { busyAction = nil }
        if savedDecision?.refused == true { error = savedDecision?.note }
    }

    func capture(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Snapshot {
        let server = LocalStore.server(api.baseURL)
        let identity = DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
        let value = Snapshot(presentation: presentation, proposal: proposal, api: api,
            guidance: DecisionGuidance.capture(text: guidance, server: server, ticketID: presentation.ticket.id,
                proposal: proposal, loadedServer: self.server, loadedIdentity: self.identity))
        snapshot = value
        return value
    }

    func approve(_ snapshot: Snapshot, ceiling: String? = nil, holder: Principal? = nil,
                 isCurrent: () -> Bool) async throws {
        guard isCurrent() else { throw Self.changed }
        try beginDecision(snapshot, action: "approve")
        defer { if matches(snapshot) { preparing = false } }
        let approval = ReviewApproval(proposalID: snapshot.proposal.proposalID,
            nextCeiling: snapshot.presentation.finalApproval ? nil : ceiling,
            nextHolder: snapshot.presentation.finalApproval ? nil : holder)
        let attachments = try await preparedAttachments(snapshot)
        // The draft identity goes with pictures and files even without words, so an
        // applied receipt can clear them from the note.
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval,
            ticketID: snapshot.presentation.ticket.id, proposal: snapshot.proposal, approval: approval,
            guidance: snapshot.guidance?.text, draftID: snapshot.guidance?.draftID ?? (attachments.isEmpty ? nil : snapshot.identity + ":guidance"),
            ticketTitle: snapshot.presentation.ticket.title, proposalFieldLabel: snapshot.label)
        work.decisionConversationID = snapshot.presentation.ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        do {
            let frozen = try await Outbox.shared.prepareApproval(work, server: snapshot.server,
                noteCapturedAt: snapshot.guidance?.capturedAt ?? work.created, attachmentsCapturedAt: work.created)
            guard matches(snapshot), isCurrent() else { throw Self.changed }
            try await Outbox.shared.saveApproval(frozen, proposal: snapshot.proposal, api: snapshot.api) {
                guard matches(snapshot) else { return }
                error = nil
                refresh(presentation: snapshot.presentation, proposal: snapshot.proposal)
            }
        } catch {
            guard matches(snapshot) else { throw Self.changed }
            busyAction = nil
            self.error = error.localizedDescription
            throw error
        }
    }

    func sendBack(_ snapshot: Snapshot) async throws {
        guard let guidance = snapshot.guidance else { return }
        try beginDecision(snapshot, action: "back")
        defer { if matches(snapshot) { preparing = false } }
        let attachments = try await preparedAttachments(snapshot)
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .sendBack,
            ticketID: snapshot.presentation.ticket.id, proposal: snapshot.proposal, guidance: guidance.text,
            draftID: guidance.draftID,
            ticketTitle: snapshot.presentation.ticket.title, proposalFieldLabel: snapshot.label)
        work.decisionConversationID = snapshot.presentation.ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        try enqueue(work, snapshot: snapshot, action: "back")
    }

    private func matches(_ snapshot: Snapshot) -> Bool {
        server == snapshot.server && identity == snapshot.identity
    }

    private func beginDecision(_ snapshot: Snapshot, action: String) throws {
        guard matches(snapshot) else { throw Self.changed }
        guard busyAction == nil else { throw CancellationError() }
        busyAction = action
        preparing = true
        error = nil
    }

    /// The note and its actions stay locked while the files prepare and the decision saves.
    private func preparedAttachments(_ snapshot: Snapshot) async throws -> [ConversationSend.Piece] {
        let pieces: [ConversationSend.Piece]
        do { pieces = try await noteAttachments.preparedContent().filter { $0.piece != "text" } }
        catch {
            // Another proposal loaded meanwhile: its card keeps its own state.
            guard matches(snapshot) else { throw Self.changed }
            busyAction = nil
            let message = error is CancellationError ? "A photo is still being prepared." : error.localizedDescription
            self.error = message
            throw APIError(status: 0, message: message)
        }
        guard matches(snapshot) else { throw Self.changed }
        return pieces
    }
    private static let changed = APIError(status: 0, message: "The proposal changed. Review it again.")

    private func enqueue(_ work: PendingWork, snapshot: Snapshot, action: String) throws {
        do {
            let facts = try LocalStore.shared.outgoing.decisionSummaries(server: snapshot.server, ticketID: snapshot.presentation.ticket.id)
            guard !facts.contains(where: {
                $0.proposalField == snapshot.proposal.field && $0.proposalID == snapshot.proposal.proposalID
                    && $0.proposalCreatedAt == snapshot.proposal.createdAt
                    && !$0.refused
            }) else { throw APIError(status: 0, message: "This proposal already has a saved decision.") }
        } catch { if !pending { busyAction = nil }; self.error = error.localizedDescription; throw error }
        busyAction = action
        do {
            try Outbox.shared.enqueue(work, api: snapshot.api)
            error = nil
            refresh(presentation: snapshot.presentation, proposal: snapshot.proposal)
        } catch { busyAction = nil; self.error = error.localizedDescription; throw error }
    }
}

struct TicketProposalCard: View {
    let presentation: TicketPresentation
    let proposal: TicketProposal
    @Bindable var decision: TicketDecisionState
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    private var label: String { presentation.manifest.fields.first { $0.id == proposal.field }?.label ?? proposal.field }
    private var identity: String { LocalStore.server(store.baseURL) + ":" + DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal) }

    var body: some View {
        DecisionProposalCard(fieldLabel: label, reviewer: presentation.holderLabel(presentation.ticket.ceilingHolder),
            text: proposal.body, baseURL: store.baseURL, dock: .conversation(.ticket(presentation.ticket.id))) {
                guard !decision.pending, decision.busyAction == nil else { return }
                _ = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                decision.sheet = .reviewer
            }
            .opacity(decision.pending ? 0.4 : 1)
            .task(id: identity) { decision.load(presentation: presentation, proposal: proposal, api: store.client) }
            .onAppear { decision.reloadNote() }
            // A saved decision that the server refuses later; loading one already refused stays silent.
            .onChange(of: decision.savedDecision?.refused) { old, refused in if old == false && refused == true { Haptics.play(.error) } }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
                decision.refresh(presentation: presentation, proposal: proposal)
                if ["sent", "failed"].contains(decision.savedDecision?.state ?? "") { Task { await refresh() } }
            }
            .decisionSheets($decision.sheet, ticket: decision.snapshot?.presentation.ticket,
                manifest: decision.snapshot.map { ReviewWorkerManifest(workflow: $0.presentation.manifest) },
                note: decision.snapshot?.guidance?.text,
                onDismiss: {},
                approve: { ceiling, holder in
                    guard let snapshot = decision.snapshot else { throw APIError(status: 0, message: "The proposal changed. Review it again.") }
                    try await decision.approve(snapshot, ceiling: ceiling, holder: holder) {
                        store.permitsApproval(server: snapshot.server, ticket: snapshot.presentation.ticket, proposal: snapshot.proposal)
                    }
                },
                setReviewer: { holder in
                    guard let snapshot = decision.snapshot else { return }
                    _ = try await decision.scopeChange.save(api: snapshot.api, ticket: snapshot.presentation.ticket, ceiling: nil, holder: holder)
                    await refresh()
                })
    }
}

struct TicketDecisionDock: View {
    let presentation: TicketPresentation
    let proposal: TicketProposal
    @Bindable var decision: TicketDecisionState
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    private var nextStage: String? { presentation.manifest.advance?[presentation.ticket.stage] }

    private var ready: Bool {
        nextStage != nil && !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client)
    }
    private var server: String { LocalStore.server(store.baseURL) }

    var body: some View {
        DecisionVoiceNote(isActive: scenePhase == .active, draftID: decision.noteDraftID, canRecord: ready && decision.busyAction == nil,
                          savedKey: LocalStore.shared.outgoingRevision(server),
                          savedVoice: { decision.noteDraftID.map { Outbox.shared.entries(server, draftID: $0) } ?? [] },
                          refreshSaved: {}, reloadDraft: { decision.reloadNote() }) { (voice: DecisionVoiceParts) -> DecisionNoteActions in
            DecisionNoteActions(note: $decision.guidance, showsSendBack: proposal.field != "brief",
                canReturn: presentation.ticket.conversationId != nil, ready: ready,
                busyAction: decision.busyAction, error: decision.error ?? voice.error,
                noteEnabled: !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client) && voice.noteEnabled, accessory: voice.accessory,
                attachments: decision.noteAttachments,
                focusRequest: voice.focusRequest, blurRequest: voice.blurRequest,
                onApprove: {
                    let snapshot = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                    if presentation.finalApproval {
                        // The decision shows its own failure on the card.
                        Haptics.prepare(.success)
                        let shown = decision.error
                        Task {
                            do {
                                try await decision.approve(snapshot) {
                                    store.permitsApproval(server: snapshot.server, ticket: snapshot.presentation.ticket, proposal: snapshot.proposal)
                                }
                                Haptics.play(.success)
                            } catch { Haptics.playError(shown: shown, now: decision.error) }
                        }
                    } else {
                        decision.sheet = .approve
                    }
                }, onSendBack: {
                    let snapshot = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                    Haptics.prepare(.success)
                    let shown = decision.error
                    Task {
                        do { try await decision.sendBack(snapshot); Haptics.play(.success) }
                        catch { Haptics.playError(shown: shown, now: decision.error) }
                    }
                })
        }
    }
}
