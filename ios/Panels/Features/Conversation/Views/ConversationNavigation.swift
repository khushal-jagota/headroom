import SwiftUI
import UIKit
import UniformTypeIdentifiers
import PhotosUI

enum ConversationLayout {
    static let restingInset: CGFloat = 34
    static let cardInset: CGFloat = 12
    static let restingHeight: CGFloat = 48
    static let cardHeight: CGFloat = 95
    /// The docked status row. Its tap area also covers the space above and below it,
    /// from the dock's top line to the composer.
    static let lineHeight: CGFloat = 36
    static let lineTopPadding: CGFloat = 6
    static let lineBottomPadding: CGFloat = 4
    /// Both composers' distance from the bottom of the screen, and from the keyboard.
    static let dockBottom: CGFloat = 16
    static let dockAboveKeyboard: CGFloat = 8
}

/// The keyboard across a conversation's own push and pop. While the dock on its owner's page,
/// or its full page, holds the keyboard, opening the full page, Back and the edge swipe hand the
/// keyboard to the composer that arrives, so the keyboard and both composers stay still.
/// A dock under an artifact takes no part: its Back closes the keyboard, as any other page's.
@MainActor final class ConversationKeyboard {
    static let shared = ConversationKeyboard()
    /// Whether the keyboard is up, so a composer that appears during a transition starts at its height.
    private(set) var up = false
    /// The conversation composer that holds the keyboard.
    private var holder: (owner: ConversationOwner, input: UUID)?
    private var observers: [NSObjectProtocol] = []

    private init() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = true }
            },
            center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = false; self?.holder = nil }
            },
        ]
    }

    func focusChanged(_ focused: Bool, owner: ConversationOwner, input: UUID, passes: Bool) {
        if focused { holder = passes ? (owner, input) : nil } else if holder?.input == input { holder = nil }
    }

    /// The keyboard is up on one of this conversation's composers, so a transition between them keeps it.
    func keepsKeyboard(for owner: ConversationOwner) -> Bool { up && holder?.owner == owner }
}

/// Each page's docked conversation model and voice recorder, by owner. The full conversation
/// opened from that page uses the same model, so the draft, the outbox state, the transcript
/// and the read point stay one, and the same recorder, so a recording keeps going into it.
/// Held weakly: the page owns both. While the full page is open, the page's own docked
/// surface rests, so one model follows one tail.
@MainActor @Observable final class ConversationModelShelf {
    private final class Entry {
        weak var model: ConversationModel?
        weak var speech: ConversationSpeech?
        init(_ model: ConversationModel, _ speech: ConversationSpeech) { self.model = model; self.speech = speech }
    }
    @ObservationIgnored private var entries: [ConversationOwner: Entry] = [:]
    private(set) var openPages: Set<ConversationOwner> = []
    func setPageOpen(_ open: Bool, for owner: ConversationOwner) {
        if open { openPages.insert(owner) } else { openPages.remove(owner) }
    }
    func register(_ model: ConversationModel, speech: ConversationSpeech, for owner: ConversationOwner) {
        entries = entries.filter { $0.value.model != nil }
        entries[owner] = Entry(model, speech)
    }
    func model(for owner: ConversationOwner) -> ConversationModel? { entries[owner]?.model }
    func speech(for owner: ConversationOwner) -> ConversationSpeech? { entries[owner]?.speech }
}

extension EnvironmentValues {
    @Entry var conversationModels: ConversationModelShelf? = nil
}

struct ConversationNavigation: ViewModifier {
    let owner: ConversationOwner
    let conversationID: String?
    var refreshError: String?
    var retry: (() async -> Void)?
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.conversationModels) private var conversationModels
    var textEntry: ScreenTextEntryContext? = nil
    /// False for the dock under an artifact, which keeps no keyboard across navigation.
    var passesKeyboard = true
    /// The docked composer exists only while its page is the top page, so a pushed
    /// page, the full conversation included, never has a second composer under it.
    @State private var pageVisible = false
    /// The docked surface's last height. While a pushed page covers this one, the same
    /// room stays at the bottom, so the page's scroll position is not clamped to a shorter
    /// inset and Back returns to where the owner left it.
    @State private var surfaceHeight: CGFloat = 0
    @State private var model = ConversationModel()
    @State private var speech = ConversationSpeech()

    @ViewBuilder func body(content: Content) -> some View {
        if let textEntry { navigation(content: content, textEntry: textEntry) }
        else { ScreenTextEntryScope { textEntry in navigation(content: content, textEntry: textEntry) } }
    }

    private func navigation(content: Content, textEntry: ScreenTextEntryContext) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if pageVisible {
                    AfterSidebarClose {
                        ConversationSurface(owner: owner, conversationID: conversationID, isPage: false,
                                            active: !(conversationModels?.openPages.contains(owner) ?? false),
                                            open: {
                                                if passesKeyboard, ConversationKeyboard.shared.keepsKeyboard(for: owner) { open() }
                                                else { textEntry.endEditingBeforeNavigation { open() } }
                                            },
                                            model: model, speech: speech, refreshError: refreshError, retry: retry,
                                            passesKeyboard: passesKeyboard)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { surfaceHeight = $0 }
                    }
                } else {
                    Color.clear.frame(height: surfaceHeight).accessibilityHidden(true)
                }
            }
            .onAppear { pageVisible = true; conversationModels?.register(model, speech: speech, for: owner) }
            .onDisappear { pageVisible = false }
            .onChange(of: store.baseURL) { _, _ in
                speech.cancel(); model = ConversationModel(); conversationModels?.register(model, speech: speech, for: owner)
            }
    }

    private func open() {
        openRoute(.conversation(owner: owner, id: conversationID, linked: false))
    }
}

/// The full conversation, a page of its own on the destination's path.
struct ConversationScreen: View {
    let owner: ConversationOwner
    let conversationID: String?
    /// A link to one exact conversation reads as history once another is current.
    let linked: Bool
    /// A linked conversation reads on its own; otherwise the page shares its owner's docked model.
    @State private var ownModel = ConversationModel()
    /// The docked model this page first shared, kept for the page's life. An artifact opened
    /// from the page docks its own composer, which registers a second model for the owner and
    /// is gone once the artifact closes; the page stays on the model it opened with.
    @State private var sharedModel: ConversationModel?
    @State private var ownSpeech = ConversationSpeech()
    /// The docked recorder this page first shared, kept like the model, so a recording
    /// started on the page keeps going here.
    @State private var sharedSpeech: ConversationSpeech?
    @Environment(AppStore.self) private var store
    @Environment(\.conversationModels) private var conversationModels
    private var model: ConversationModel { linked ? ownModel : sharedModel ?? conversationModels?.model(for: owner) ?? ownModel }
    private var speech: ConversationSpeech { linked ? ownSpeech : sharedSpeech ?? conversationModels?.speech(for: owner) ?? ownSpeech }

    var body: some View {
        ScreenTextEntryScope { textEntry in
            ConversationSurface(owner: owner, conversationID: conversationID, isPage: true, active: true, open: {},
                                model: model, speech: speech, checksCurrentConversation: linked && conversationID != nil,
                                passesKeyboard: !linked)
                .navigationTitle("").navigationBarTitleDisplayMode(.inline)
                .modifier(ConversationBarWithoutEdge())
                .toolbar {
                    // Focus, Team and Full are in ⋯. Team shows only when this home serves it.
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Picker("Conversation lens", selection: Binding(get: { model.lens }, set: { model.selectLens($0) })) {
                                ForEach(model.lenses, id: \.self) { lens in
                                    Text(lens.rawValue.capitalized).tag(lens)
                                }
                            }
                            .onChange(of: model.lens) { _, _ in Haptics.play(.selection) }
                        } label: {
                            Image(systemName: "ellipsis")
                        }
                        .accessibilityLabel("Conversation actions")
                        .accessibilityIdentifier("conversation-actions")
                        .accessibilityValue(model.lens.rawValue.capitalized)
                    }
                }
        }
        .onAppear {
            guard !linked else { return }
            conversationModels?.setPageOpen(true, for: owner)
            if sharedModel == nil { sharedModel = model }
            if sharedSpeech == nil { sharedSpeech = speech }
        }
        .onDisappear { if !linked { conversationModels?.setPageOpen(false, for: owner) } }
        .onChange(of: store.baseURL) { _, _ in speech.cancel(); ownModel = ConversationModel(); sharedModel = nil; sharedSpeech = nil }
    }
}

/// The full conversation's top edge, as in iMessage: messages darken into the page colour,
/// solid behind the status bar, and clear where the thread's first row rests. The system bar
/// draws no background, line or edge effect of its own here, so nothing else marks the edge.
private struct ConversationTopFade: View {
    /// How far into the thread the fade clears: the thread's own top margin, so the first row
    /// rests clear of it.
    static let tail: CGFloat = 12
    /// How far below a machine label messages darken. The label's strip has no messages
    /// behind it, so this fade lies wholly over the thread, as deep as the one behind the bar.
    static let belowLabel: CGFloat = 48
    /// The thread starts under the bar. Otherwise a machine label sits between them, and the
    /// fade starts below it.
    let underBar: Bool
    /// How far the thread is scrolled from its top. Under a machine label the fade lies over the
    /// first row at rest, so it shows only as messages scroll under it, fully once scrolled by
    /// its depth, as in iMessage. Under the bar the first row rests below the fade.
    let scrolledFromTop: CGFloat
    /// From the screen's top to the thread's top, while the thread starts under the bar.
    @State private var measuredAbove: CGFloat = 0

    var body: some View {
        let total = max(underBar ? measuredAbove + Self.tail : Self.belowLabel, 1)
        // Under the bar: solid behind the status bar, darkened behind the buttons, clear at the
        // first row. Under a label: solid at the label, then darkening away over the thread.
        let stops: [Gradient.Stop] = underBar ? [
            .init(color: PanelsTheme.surface, location: 0),
            .init(color: PanelsTheme.surface, location: measuredAbove * 0.6 / total),
            .init(color: PanelsTheme.surface.opacity(0.85), location: measuredAbove / total),
            .init(color: PanelsTheme.surface.opacity(0), location: 1),
        ] : [
            .init(color: PanelsTheme.surface, location: 0),
            .init(color: PanelsTheme.surface.opacity(0.85), location: 0.35),
            .init(color: PanelsTheme.surface.opacity(0), location: 1),
        ]
        Color.clear
            .frame(height: underBar ? Self.tail : Self.belowLabel)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { measuredAbove = max($0, 0) }
            .background(alignment: .bottom) {
                LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom).frame(height: total)
                    .opacity(underBar ? 1 : scrolledFromTop / Self.belowLabel)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// The bar keeps only its buttons over the full conversation; the page draws its own top fade.
private struct ConversationBarWithoutEdge: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.toolbarBackground(.hidden, for: .navigationBar).scrollEdgeEffectHidden(true, for: .top)
        } else {
            content.toolbarBackground(.hidden, for: .navigationBar)
        }
    }
}

/// Both navigation destinations share the page-owned draft and conversation model.
private struct ConversationSurface: View {
    let owner: ConversationOwner
    let conversationID: String?
    let isPage: Bool
    let active: Bool
    let open: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: ConversationModel
    let speech: ConversationSpeech
    var refreshError: String?
    var retry: (() async -> Void)?
    var checksCurrentConversation = false
    var passesKeyboard = true
    @State private var currentConversationConfirmed = false
    private var currentReference: String?? {
        if let current = store.currentConversationID(owner) { return .some(current) }
        return conversationID.map { .some($0) }
    }
    private var currentReferenceKey: String {
        guard let current = currentReference else { return "unknown" }
        return current.map { "conversation:" + $0 } ?? "none"
    }
    private var readOnly: Bool {
        guard checksCurrentConversation else { return false }
        if let current = store.currentConversationID(owner) { return current != conversationID }
        return !currentConversationConfirmed
    }
    @State private var changingQueue = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var keyboardUp = ConversationKeyboard.shared.up
    /// The window's bottom inset: the home bar's, never the keyboard's. Read with the layout,
    /// so the dock takes its place in its first frame.
    private var homeBarInset: CGFloat {
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets.bottom ?? 0
    }
    /// How far the thread is scrolled from its top, up to the fade's depth under a machine label.
    @State private var threadScrolledFromTop: CGFloat = 0
    /// A status that has not arrived after this wait is unknown, not still on its way.
    @State private var activityWaitEnded = false
    @Environment(\.screenTextEntry) private var textEntry

    private var dockActivity: TicketMachine.DockActivity {
        TicketMachine.dockActivity(owner: owner, statusCurrent: model.status?.authority == "current",
            readFailed: model.error != nil || store.serverUnreachable, locale: model.machineLocale,
            health: store.executorHealth, waitEnded: activityWaitEnded)
    }

    var body: some View {
        conversation
        .task(id: "\(store.baseURL)|\(conversationID ?? "new")") {
            activityWaitEnded = false
            do { try await Task.sleep(for: .seconds(2)); activityWaitEnded = true } catch {}
        }
        .task(id: "\(store.baseURL)|\(conversationID ?? "new")|\(scenePhase == .active)|\(active)|\(store.serverUnreachable)|\(currentReferenceKey)") {
            guard active, scenePhase == .active else { return }
            if checksCurrentConversation { model.selectConversation(conversationID) }
            else if let current = currentReference { model.selectConversation(current) }
            model.restore(owner: owner, api: store.client, recoverConversationID: false)
            model.reloadDraft()
            if case .ticket(let id) = owner {
                let api = store.client
                let ticket = store.resources.handle(TicketResources.detail(id))
                ticket.acquire()
                defer { ticket.release() }
                // The page's Ticket, or the row that opened it, already names the machine.
                if let detail = ticket.value?.detail {
                    model.machineLocale = detail.locale; model.machineId = detail.machineId
                } else if let row = store.presentation?.ticketsById[id] {
                    model.machineLocale = row.locale; model.machineId = row.machineId
                }
                await ticket.refresh()
                guard !Task.isCancelled, api.baseURL == store.baseURL else { return }
                model.machineLocale = ticket.value?.detail.locale
                model.machineId = ticket.value?.detail.machineId
            }
            if checksCurrentConversation, store.currentConversationID(owner) == nil {
                let generation = model.readerGeneration
                currentConversationConfirmed = false
                do {
                    let current = try await store.client.currentConversation(owner)
                    guard !Task.isCancelled, generation == model.readerGeneration else { return }
                    currentConversationConfirmed = current == conversationID
                } catch {
                    guard !Task.isCancelled, generation == model.readerGeneration else { return }
                    model.reportReadFailure(error, transcript: false)
                }
            }
            // The open tail below delivers the transcript and status. A conversation that
            // has not started yet has only its owner's start values to read.
            if model.conversationID == nil { await readConfiguration() }
        }
        .task(id: "tail|\(store.baseURL)|\(model.conversationID ?? "")|\(model.lens)|\(scenePhase == .active)|\(active)|\(store.serverUnreachable)|\(model.scopeRevision)") {
            guard active, scenePhase == .active, let id = model.conversationID else { return }
            var misses = 0
            while !Task.isCancelled {
                let after = model.tailAfterSequence(transcript: isPage)
                let generation = model.beginTail(resuming: after != nil)
                defer { model.endTail(generation: generation) }
                var applied = false, failed = false
                // The first snapshot can be slow or lost on a poor link. Then one plain read
                // fills the screen, so the chat never waits on the tail alone.
                let fallback = Task { @MainActor in
                    try await Task.sleep(for: .seconds(4))
                    guard !Task.isCancelled, model.tailAfterSequence == nil else { return }
                    await model.refresh(using: store.client, transcript: isPage)
                }
                defer { fallback.cancel() }
                do {
                    for try await frame in store.client.conversationTail(id, lens: model.lens, transcript: isPage, ranges: model.retainedRanges, after: after) {
                        let before = configurationFacts
                        guard await model.applyTail(frame, transcript: isPage, generation: generation, using: store.client) else {
                            break
                        }
                        // Held prompts, the read boundary and the running model change with a
                        // new owner message, a turn edge or a held prompt's arrival, and are
                        // read once per connection.
                        if !applied || configurationFacts != before { await readConfiguration() }
                        applied = true
                    }
                } catch {
                    if Task.isCancelled || model.conversationID != id { return }
                    model.reportReadFailure(error)
                    applied = false
                    failed = true
                }
                if Task.isCancelled { return }
                // A gap or an ended healthy stream reopens promptly for a fresh snapshot, and a
                // failed connection, or a frame that could not be read, after 2 s. A stream the server ends cleanly before its
                // first frame waits 2, 4, 8 then 30 s, so a conversation the server cannot read does
                // not cost it a request every 2 s.
                misses = applied || failed ? 0 : misses + 1
                let wait: Duration = failed ? .seconds(2) : applied ? .milliseconds(250) : .seconds(misses > 3 ? 30 : 1 << misses)
                do { try await Task.sleep(for: wait) } catch { return }
            }
        }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            let before = model.outgoing
            model.syncOutbox()
            // A saved message can be held by the server; its queue lives in the configuration.
            if active, scenePhase == .active, model.outgoing != before { Task { await readConfiguration() } }
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { model.saveDisplay(force: true) } }
        .onChange(of: store.baseURL) { _, _ in speech.cancel() }
    }

    private var configurationFacts: String {
        "\(model.status?.rest.latestOwnerMessageSequence ?? -1)|\(model.status?.turnRunning.map(String.init) ?? "unknown")|\(model.deliveredHeldPromptCount)"
    }

    private func readConfiguration() async {
        let api = store.client
        let id = model.conversationID, generation = model.readerGeneration
        do {
            let configuration = try await api.conversationConfiguration(owner, id: id)
            guard !Task.isCancelled, api.baseURL == store.baseURL, generation == model.readerGeneration, id == model.conversationID else { return }
            model.applyConfiguration(configuration)
        } catch {
            // A configuration this build cannot read says so, as any other failed read does.
            guard !Task.isCancelled, generation == model.readerGeneration, id == model.conversationID else { return }
            model.reportReadFailure(error, transcript: false)
        }
    }

    private var conversation: some View {
        VStack(spacing: 0) {
            if !isPage { PanelsTheme.border.frame(height: 1) }
            header
            if isPage, TicketMachine.isExternal(model.machineLocale) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    TicketMachineLabel(locale: model.machineLocale, machineId: model.presentedMachineId, selectable: true)
                    if TicketMachine.activityUnknown(model.machineLocale, health: store.executorHealth) {
                        PanelsSelectableText(TicketMachine.unknownActivityText(model.machineLocale, machineId: model.presentedMachineId, machines: store.machines), font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
                        PanelsSelectableText(store.executorHealth?.contactSentence ?? "Last contact: unknown.", font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
                    }
                }.font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, AgentPageLayout.gutter)
            }
            if isPage {
                // Messages darken into the page at the thread's top: under the bar, or under the
                // machine label when a Ticket runs on another machine.
                ConversationThread(model: model, owner: owner, readOnly: readOnly, active: active && scenePhase == .active && !store.contentCovered,
                                   scrolledFromTop: $threadScrolledFromTop)
                    .overlay(alignment: .top) {
                        ConversationTopFade(underBar: !TicketMachine.isExternal(model.machineLocale), scrolledFromTop: threadScrolledFromTop)
                    }
            }
            if readOnly {
                Text("Historical conversation · read only").textSelection(.enabled).font(ConversationTypography.body)
                    .foregroundStyle(PanelsTheme.faint).padding()
            } else {
                bottom.fixedSize(horizontal: false, vertical: true)
            }
        }
        // Both composers sit a fixed distance from the bottom of the screen, inside the home
        // bar's inset, or a fixed distance above the keyboard, so neither steps on open or Back.
        .padding(.bottom, keyboardUp ? ConversationLayout.dockAboveKeyboard : ConversationLayout.dockBottom - homeBarInset)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
        .background((isPage ? PanelsTheme.surface : PanelsTheme.raised).ignoresSafeArea(edges: isPage ? .all : .bottom))
        .foregroundStyle(PanelsTheme.text)
        .tint(PanelsTheme.accent)
        .preferredColorScheme(.dark)
    }

    /// The docked line that opens the full conversation. The full page has no header row.
    /// One status line, then "New ›" while a message waits, or only the chevron.
    @ViewBuilder private var header: some View {
        if !isPage {
            let working = dockActivity == .known && (model.status?.activity == .working || model.status?.activity == .background)
            // The elapsed time ticks only while the agent works.
            TimelineView(.periodic(from: .now, by: working ? 1 : 3600)) { context in
                let words = dockStatusWords(now: context.date)
                let latest = model.latestMessage
                let notDelivered = latest?.own == true && latest?.note != nil
                Button(action: open) {
                    HStack(spacing: 8) {
                        if dockActivity == .known && model.status?.activity?.holdsWork == true { RingSpinner(size: .compact) }
                        Text(words).monospacedDigit().lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if notDelivered { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red) }
                        HStack(alignment: .firstTextBaseline, spacing: 0) {
                            if model.hasUnread { Text("New ").transition(.opacity) }
                            Text(Image(systemName: "chevron.right")).fontWeight(.semibold)
                        }
                        .foregroundStyle(model.hasUnread ? PanelsTheme.accent : PanelsTheme.faint)
                        .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: model.hasUnread)
                    }
                    .font(ConversationTypography.body)
                    .frame(minHeight: ConversationLayout.lineHeight)
                    .padding(.horizontal, AgentPageLayout.gutter)
                    .padding(.top, ConversationLayout.lineTopPadding).padding(.bottom, ConversationLayout.lineBottomPadding)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(["Conversation", words.trimmingCharacters(in: .whitespaces),
                                     model.hasUnread ? "New message" : "", notDelivered ? "Not delivered" : ""]
                    .filter { !$0.isEmpty }.joined(separator: ". "))
                .accessibilityIdentifier("conversation-line")
            }
            .foregroundStyle(PanelsTheme.faint)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("conversation-header")
        }
    }

    /// The dock's status words. A status not read yet leaves the line blank at its height.
    private func dockStatusWords(now: Date) -> String {
        let activity = model.status?.activity
        switch dockActivity {
        case .notReadYet: return " "
        case .unknown: return "Current activity is unknown"
        case .known:
            if activity == .working || activity == .background {
                guard let started = model.status?.rest.backgroundWork?.startedAtUnixMilliseconds ?? model.status?.rest.latestTurn?.startedAtUnixMilliseconds else { return "Working…" }
                return "Working for " + ConversationItemPresentation.duration(max(0, Int(now.timeIntervalSince1970 - Double(started) / 1000)))
            }
            if let activity, activity.holdsWork { return activity.busyWords }
            return "Idle"
        }
    }

    private var bottom: some View {
        VStack(spacing: 8) {
            if !model.heldPrompts.isEmpty {
                VStack(spacing: 4) {
                    ForEach(model.heldPrompts, id: \.heldPromptId) { held in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(held.text).textSelection(.enabled).lineLimit(2)
                            HStack {
                                Text(held.note).textSelection(.enabled).foregroundStyle(PanelsTheme.faint)
                                Spacer(minLength: 8)
                                Button("Steer in") { changeQueue(held, discard: false) }
                                Button { changeQueue(held, discard: true) } label: {
                                    Image(systemName: "xmark").font(.system(size: 18)).frame(width: 44, height: 44)
                                }.accessibilityLabel("Remove queued message")
                            }
                        }.font(ConversationTypography.body).padding(.horizontal, 12)
                            .background(PanelsTheme.recessed, in: RoundedRectangle(cornerRadius: 12))
                    }
                }.disabled(changingQueue).padding(.horizontal, 12)
            }
            if !isPage, let request = model.status?.requests.first {
                Button(request.kind == "permission" ? "Review permission" : "Answer question", action: open)
                    .buttonStyle(ReviewButtonStyle()).padding(.horizontal, AgentPageLayout.gutter)
            } else if isPage, model.status?.requests.isEmpty == false, let id = model.conversationID {
                if let problem = model.error ?? refreshError {
                    Text(problem).font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.Web.error)
                }
                Button("Stop turn", role: .destructive) {
                    Task {
                        guard model.conversationID == id, model.status?.requests.isEmpty == false else { return }
                        Haptics.play(.press)
                        do {
                            try await store.client.interruptConversation(id)
                            await model.refresh(using: store.client, transcript: true)
                        }
                        catch { model.error = error.localizedDescription; Haptics.play(.error) }
                    }
                }.frame(minHeight: 44)
            } else {
                ConversationComposer(model: model, owner: owner, speech: speech, refreshError: refreshError, retry: retry,
                                     passesKeyboard: passesKeyboard)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-composer-region")
    }

    private func changeQueue(_ held: ConversationConfiguration.HeldPrompt, discard: Bool) {
        guard let id = model.conversationID, !changingQueue else { return }
        changingQueue = true
        let generation = model.readerGeneration
        Task {
            defer { changingQueue = false }
            do {
                let result = try await store.client.changeHeldPrompt(id, heldID: held.heldPromptId, discard: discard)
                guard generation == model.readerGeneration, id == model.conversationID else { return }
                model.applyHeldChange(result, senderID: held.senderMessageId ?? held.heldPromptId)
                Haptics.play(.success)
                await model.refresh(using: store.client, transcript: true)
                let configuration = try await store.client.conversationConfiguration(owner, id: id)
                guard generation == model.readerGeneration, id == model.conversationID else { return }
                model.applyConfiguration(configuration)
            } catch {
                if generation == model.readerGeneration, id == model.conversationID { model.error = error.localizedDescription; Haptics.play(.error) }
            }
        }
    }
}

struct ConversationThread: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    var readOnly = false
    var active = false
    /// How far the thread is scrolled from its top, up to the top fade's depth.
    @Binding var scrolledFromTop: CGFloat
    @State private var appeared = false
    /// A transcript that arrives within a second opens with no loading line.
    @State private var loadingLineDue = false
    @State private var visibleRowIDs: Set<String> = []
    @State private var choosingModel = false
    private var requests: [ConversationStatus.RequestIdentity] {
        readOnly ? [] : model.status?.requests ?? []
    }

    @ViewBuilder private func askCard(_ request: ConversationStatus.RequestIdentity) -> some View {
        if let id = model.conversationID {
            ConversationAskCard(request: request, id: id, owner: owner, model: model)
                .id("\(store.baseURL)|\(id)|\(request.rowKey)|\(request.requestId)")
        }
    }

    private var activityUnknown: Bool {
        model.status?.authority != "current" || model.error != nil || TicketMachine.conversationActivityUnknown(model.machineLocale, owner: owner, health: store.executorHealth)
    }
    private var reading: Bool { active && appeared && !store.contentCovered }
    private var readBoundary: ConversationReadBoundary? { model.openReadBoundary(active: reading) }
    @Environment(AppStore.self) private var store
    @Environment(\.screenTextEntry) private var textEntry
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scrollPolicy = ConversationScrollPolicy()
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var readingRow = ConversationReadingRow()
    @State private var scrollPhase = ScrollPhase.idle
    @State private var rowTap = ConversationRowTap()
    private func note(_ row: ConversationRow) -> String? {
        guard let item = row.item, let body = model.expandedBodies[item.key] ?? item.body?.value else { return row.note }
        let name = store.machines.first { $0.machineId == model.presentedMachineId }?.name
        guard let generic = body.answerSentence, let specific = body.answerSentence(machineName: name) else { return row.note }
        return row.note?.replacingOccurrences(of: generic, with: specific) ?? specific
    }
    /// Focus can show a task whose turn it hides: the turn's clock stands above that task.
    private func workHead(_ turn: ConversationStatus.BackgroundWork) -> some View {
        ConversationTurnClock(model: model, key: turn.key, startedAt: turn.startedAtUnixMilliseconds,
                              settled: true, duration: nil, activityUnknown: activityUnknown)
            .padding(.bottom, 16)
    }

    var body: some View {
        let layout = model.threadLayout
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if model.status?.diagnosticsExpired == true {
                        ConversationStatusLineView(line: .init(mark: .icon(.info), words: "Some diagnostic history expired."))
                            .padding(.bottom, 16).accessibilityIdentifier("conversation-diagnostics-expired")
                    }
                    if model.older != nil {
                        Button("Earlier messages") {
                            Task {
                                await model.loadOlder(using: store.client) {
                                    guard appeared, scrollPhase == .idle, !scrollPolicy.shouldFollowContent,
                                          !scrollPolicy.returningToLatest else { return }
                                    chooseReadingRow()
                                    if let id = readingRow.id, let place = readingRow.places[id] {
                                        readingRow.page = .init(id: id, screen: place.onScreen)
                                    }
                                }
                            }
                        }
                            .font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.Item.action)
                            .disabled(model.loadingOlder).frame(maxWidth: .infinity, minHeight: 44).padding(.bottom, 16)
                    }
                    // Until the server's rows arrive, the chat says so. It never passes off the
                    // phone's own unsent messages as the whole conversation.
                    if model.items.isEmpty, model.transcriptReadFailed || (model.transcriptLoading && loadingLineDue) {
                        ConversationStatusLineView(line: .init(mark: .icon(.info), words: model.transcriptReadFailed ? "Messages did not load. The app tries again." : "Loading messages"))
                            .padding(.bottom, 16)
                            .accessibilityIdentifier("conversation-transcript-loading")
                    }
                    // Focus can show a task without its turn. Put the clock above the first such row.
                    let firstWorkRow = model.hiddenWorkTurn.flatMap { turn in
                        layout.shown.first { $0.item?.turnKey == turn.key }?.id
                    }
                    ForEach(layout.shown) { row in
                        if let turn = model.hiddenWorkTurn, row.id == firstWorkRow { workHead(turn).padding(.top, layout.gapAbove[row.id] ?? 0) }
                        threadRow(row, layout: layout)
                    }
                    // Status also names requests outside the retained transcript.
                    ForEach(requests, id: \.rowKey) { request in
                        if !layout.shown.contains(where: { $0.item?.key == request.rowKey }) {
                            askCard(request).id(request.rowKey).padding(.top, 16)
                        }
                    }
                    if model.status?.stoppedWithoutEnding == true, !model.rows.contains(where: { $0.body?.kind == "turn_stopped" }) {
                        ConversationStatusLineView(line: .init(mark: .icon(.stop), words: "Stopped before it finished"))
                            .padding(.top, 16).accessibilityIdentifier("conversation-stopped-without-ending")
                    }
                    if let turn = model.hiddenWorkTurn, firstWorkRow == nil { workHead(turn).padding(.top, 16) }
                }
                }.padding(.horizontal, 20).padding(.bottom, 32)
                .coordinateSpace(.named(ConversationReadingRow.space))
                // Every row that opens is a button in the thread. Each tells the thread before it acts.
                .buttonStyle(ConversationThreadButtonStyle())
                .environment(\.conversationRowTap, rowTap)
            }
            .font(ConversationTypography.body)
            .accessibilityIdentifier("conversation-thread")
            .sheet(isPresented: $choosingModel) { ConversationModelSheet(model: model, owner: owner) }
            .safeAreaInset(edge: .bottom) {
                if let request = requests.first(where: { pending in !visibleRowIDs.contains(pending.rowKey) && model.rows.contains(where: { $0.item?.key == pending.rowKey }) }) {
                    Button(request.kind == "permission" ? "Show permission request" : "Show question") {
                        readingRow.page = nil
                        proxy.scrollTo(request.rowKey, anchor: .top)
                    }
                    .buttonStyle(ReviewButtonStyle()).padding(.horizontal, AgentPageLayout.gutter)
                }
            }
            .onAppear { appeared = true; rowTap.hold = { scrollPolicy.tap() } }
            .onChange(of: model.olderPageRevision) { _, _ in
                readingRow.seekPage { proxy.scrollTo($0, anchor: .top) }
            }
            .onDisappear {
                appeared = false
                readingRow.page = nil
                visibleRowIDs = []
                model.setVisibleRows([])
                model.setThreadMoving(false)
                model.credentialDrafts.clearSecrets()
            }
            .onChange(of: model.lens) { _, _ in
                readingRow.page = nil
                readingRow.held.release()
                readingRow.places = readingRow.places.filter { id, _ in layout.shown.contains { $0.id == id } }
                visibleRowIDs = visibleRowIDs.intersection(readingRow.places.keys)
                updateVisibleRows()
                model.setVisibleRows(visibleRowIDs)
            }
            .onChange(of: model.showDeferredLatest) { _, delayed in
                if delayed && appeared && scrollPhase == .idle && scrollPolicy.shouldFollowContent {
                    model.resumeWindowIfReady(followingLatest: true)
                }
            }
            .onChange(of: visibleRowIDs) { _, ids in model.setVisibleRows(ids) }
            .onChange(of: model.conversationID) { _, _ in
                visibleRowIDs = []
                model.setThreadMoving(false)
                // The page can switch to the owner's next conversation in place. That one
                // opens at its newest line, with nothing of the last one's reading kept.
                scrollPolicy = ConversationScrollPolicy()
                readingRow = ConversationReadingRow()
                position.scrollTo(edge: .bottom)
            }
            .task(id: readBoundary) { await model.acknowledgeOpenChat(active: reading, using: store.client) }
            .contentMargins(.top, ConversationTopFade.tail, for: .scrollContent)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(scrollPolicy.shouldFollowContent ? .bottom : .top, for: .sizeChanges)
            .gesture(TapGesture().onEnded { textEntry?.endEditing() })
            .scrollDismissesKeyboard(.interactively)
            .scrollPosition($position)
            .onScrollPhaseChange { old, phase, context in
                scrollPhase = phase
                if phase != .idle {
                    readingRow.held.release()
                    readingRow.page = nil
                } else {
                    updateVisibleRows()
                    model.setVisibleRows(visibleRowIDs)
                }
                model.setThreadMoving(phase != .idle)
                chooseReadingRow()
                if phase == .tracking || phase == .interacting { scrollPolicy.beginGesture() }
                if phase == .idle {
                    if scrollPolicy.returningToLatest {
                        scrollPolicy.finishReturn()
                        position.scrollTo(edge: .bottom)
                    } else if old != .animating && scrollPolicy.userScrolling {
                        scrollPolicy.endGesture(distance: distanceFromLatest(context.geometry))
                    }
                }
            }
            .onScrollGeometryChange(for: CGSize.self) {
                CGSize(width: $0.containerSize.height, height: $0.contentSize.height)
            } action: { _, size in
                readingRow.height = size.width
                updateVisibleRows()
                if scrollPolicy.shouldFollowContent { position.scrollTo(edge: .bottom) }
            }
            .onScrollGeometryChange(for: CGFloat.self) {
                min(max($0.contentOffset.y + $0.contentInsets.top, 0), ConversationTopFade.belowLabel)
            } action: { _, new in scrolledFromTop = new }
            .onScrollGeometryChange(for: ThreadScroll.self) { ThreadScroll(offset: $0.contentOffset.y + $0.contentInsets.top, distanceFromLatest: distanceFromLatest($0)) } action: { _, new in
                readingRow.offset = new.offset
                readingRow.held.measure(new.offset)
                if let y = readingRow.restoredOffset() { position.scrollTo(y: y) }
                updateVisibleRows()
                if scrollPhase != .idle && scrollPhase != .animating { chooseReadingRow() }
                scrollPolicy.measure(distance: new.distanceFromLatest)
            }
            .onChange(of: model.rows.last.map { [$0.id, $0.text, $0.note ?? ""] }) { old, new in
                // A deferred body read in place, such as Read message, is not new output.
                let readInPlace = old?.first == new?.first && model.rows.last?.item?.body?.reference != nil
                if old != nil && !readInPlace { scrollPolicy.receiveOutput() }
                // Layout, not the pre-layout text update, owns bottom alignment.
            }
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if scrollPolicy.showLatest || model.hasNewerHistory || model.showDeferredLatest {
                        Button {
                            readingRow.page = nil
                            Task {
                                if model.hasNewerHistory || model.waitingForTrim { await model.returnToLatest(using: store.client) }
                            }
                            scrollPolicy.returnToLatest()
                            withAnimation(reduceMotion ? nil : PanelsSpring.move.animation, completionCriteria: .removed) {
                                position.scrollTo(edge: .bottom)
                            } completion: {
                                // Also handles Reduce Motion / a no-op scroll, which
                                // need not enter the native animating phase.
                                if scrollPolicy.returningToLatest {
                                    scrollPolicy.finishReturn()
                                    position.scrollTo(edge: .bottom)
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                if scrollPolicy.hasNewOutput {
                                    Circle().fill(PanelsTheme.accent).frame(width: 6, height: 6)
                                }
                                Text("Latest")
                                Image(systemName: "arrow.down")
                            }
                            .font(ConversationTypography.body)
                            .foregroundStyle(PanelsTheme.text)
                            .padding(.horizontal, 14).frame(height: 44)
                            .background(PanelsTheme.raised, in: Capsule())
                            .overlay(Capsule().stroke(PanelsTheme.border))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Latest")
                        .accessibilityValue(scrollPolicy.hasNewOutput ? "New output" : "")
                        .accessibilityHint("Scroll to the latest message")
                        .padding(.trailing, 16).padding(.bottom, 16)
                        .transition(.opacity)
                    }
                }
                .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: scrollPolicy.showLatest)
            }
        }
        .reviewArtifactLinks(dock: .conversation(owner))
        .task(id: model.conversationID) {
            loadingLineDue = false
            do { try await Task.sleep(for: .seconds(1)); loadingLineDue = true } catch {}
        }
    }

    @ViewBuilder private func threadRow(_ row: ConversationRow, layout: ConversationThreadLayout) -> some View {
        VStack(alignment: row.own ? .trailing : .leading, spacing: 0) {
            HStack(spacing: 0) {
                if row.own { Spacer(minLength: 28) }
                // A live permission request or question is answered here, in its card.
                if let request = requests.first(where: { $0.rowKey == row.item?.key }) {
                    askCard(request)
                } else {
                    ConversationTranscriptRow(row: row, model: model, activityUnknown: activityUnknown,
                                              answerNote: note(row), readOnly: readOnly, steps: layout.steps[row.id] ?? [],
                                              chooseModel: readOnly ? nil : { choosingModel = true })
                        .layoutPriority(1)
                }
                if !row.own { Spacer(minLength: 0) }
            }
            if row.own, let note = row.note { ownMessageNote(row, note: note) }
        }
            .padding(.top, layout.gapAbove[row.id] ?? 0)
            .id(row.id)
            .onGeometryChange(for: ConversationReadingRow.Place.self) {
                let onScreen = $0.frame(in: .scrollView(axis: .vertical))
                let gap = layout.textInset(for: row)
                return ConversationReadingRow.Place(top: $0.frame(in: .named(ConversationReadingRow.space)).minY + gap,
                                                    onScreen: onScreen.minY + gap, bottomOnScreen: onScreen.maxY,
                                                    gap: gap)
            } action: { place in hold(row.id, place: place) }
            .onDisappear {
                readingRow.places[row.id] = nil
                updateVisibleRows()
            }
    }

    private func updateVisibleRows() {
        if let visible = readingRow.visibleIDs(), visible != visibleRowIDs { visibleRowIDs = visible }
    }

    /// Keeps the row being read where it is on screen while the reader is still and a row
    /// above it changes height or leaves the kept window. The scroll place moves by exactly
    /// as much as that row moved in the content. While the list scrolls, its own height
    /// guesses are its business: a correction then would fight the finger or the fling.
    private func hold(_ id: String, place: ConversationReadingRow.Place) {
        let previous = readingRow.places[id]
        readingRow.places[id] = place
        let visible = readingRow.isVisible(place)
        if visible {
            if !visibleRowIDs.contains(id) { visibleRowIDs.insert(id) }
        } else if visibleRowIDs.contains(id), readingRow.height > 0,
                  visibleRowIDs.count > 1 || readingRow.held.target == nil {
            visibleRowIDs.remove(id)
        }
        // A page of unseen rows gives the lazy stack only an estimate. Make
        // it lay out the named row, then restore the inset in that same pass.
        if readingRow.page?.id == id {
            if let y = readingRow.restoredOffset() { position.scrollTo(y: y) }
            return
        }
        // A row the list drew again has no earlier place to compare.
        guard readingRow.id == id, let previous else { return }
        let moved = place.top - previous.top
        guard abs(moved) > 0.5, scrollPhase == .idle,
              !scrollPolicy.shouldFollowContent, !scrollPolicy.returningToLatest else { return }
        position.scrollTo(y: readingRow.held.hold(moved: moved, measured: readingRow.offset))
    }
    /// The reader's row is the one at the top edge of the screen. It changes only when the
    /// reader scrolls, so a layout change cannot hand the hold to a row it moved.
    private func chooseReadingRow() {
        let places = readingRow.places.filter { readingRow.isVisible($0.value) }
        let id = places.first { $0.value.onScreen <= 0.5 && $0.value.bottomOnScreen > 0.5 }?.key
            ?? places.filter { $0.value.onScreen > 0.5 }.min { $0.value.onScreen < $1.value.onScreen }?.key
        readingRow.id = id
    }

    private func distanceFromLatest(_ geometry: ScrollGeometry) -> Double {
        max(0, geometry.contentSize.height - geometry.visibleRect.maxY)
    }
}

private struct ThreadScroll: Equatable {
    /// The scroll place as `ScrollPosition` counts it: from the top of the content, inside its insets.
    let offset: Double
    let distanceFromLatest: Double
}

/// A backend's mark in a 16-point frame: the bundled mark, the driver's PNG icon, or its
/// initials. With no backend at all the frame stays clear, so nothing moves.
struct ConversationBackendMark: View {
    let backend: String?
    @Environment(AppStore.self) private var store
    @State private var picture: UIImage?
    @State private var pictureURL: URL?
    @State private var failedURL: URL?
    private var mark: DriverMark? {
        backend.map { key in DriverMark.resolve(key: key, catalog: store.drivers, bundled: { UIImage(named: $0) != nil }, server: store.baseURL) }
    }
    var body: some View {
        let mark = self.mark
        Group {
            switch mark {
            case .bundled(let name)?:
                // The asset's own rendering intent decides tinting.
                Image(name).resizable().scaledToFit()
            case .remote(let url, let template)?:
                if pictureURL == url, let picture {
                    // The rendering mode rides on the UIImage itself: a segmented Picker turns
                    // each segment into a UIImage and drops SwiftUI's .renderingMode, which
                    // would tint a full-colour picture as a template.
                    Image(uiImage: picture.withRenderingMode(template ? .alwaysTemplate : .alwaysOriginal))
                        .renderingMode(template ? .template : .original).resizable().scaledToFit()
                } else if failedURL == url {
                    initials(DriverMark.initials(backend ?? ""))
                } else { Color.clear }
            case .initials(let text)?: initials(text)
            case nil: Color.clear
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityLabel(backend.map { store.backendLabel($0) } ?? "")
        .accessibilityHidden(backend == nil)
        .task(id: mark) {
            guard case .remote(let url, _)? = mark, pictureURL != url else { return }
            if let cached = DriverIconCache.pictures[url] { picture = cached; pictureURL = url; return }
            do {
                let data = try await store.client.driverIcon(url)
                guard let image = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                DriverIconCache.pictures[url] = image
                picture = image; pictureURL = url
            } catch {
                if !Task.isCancelled { failedURL = url }
            }
        }
    }
    private func initials(_ text: String) -> some View {
        RoundedRectangle(cornerRadius: PanelsTheme.Radius.sm).fill(PanelsTheme.recessed)
            .overlay(Text(text).font(.caption2).lineLimit(1).minimumScaleFactor(0.5))
    }
}

/// Driver icons fetched this session, keyed by their versioned URL.
@MainActor enum DriverIconCache {
    static var pictures: [URL: UIImage] = [:]
}

struct ConversationModelSheet: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var backends: [TicketBackend] = []
    @State private var loaded = false
    @State private var backend = ""
    @State private var selection = ""
    @State private var effort = ""
    @State private var error: String?
    private var selected: TicketBackend? { backends.first { $0.id == backend } }
    private var efforts: [String] { selected?.availableModels.first { $0.id == selection }?.reasoningEffortOptions ?? selected?.reasoningEffortOptions ?? [] }
    var body: some View {
        NavigationStack {
            Form {
                Section("Agent") {
                    if selected == nil && error == nil {
                        if !loaded { RingSpinner("Loading models…") }
                        else if backend.isEmpty { Text("No agents available on this machine.") }
                        else { Text("\(store.backendLabel(backend)) is unavailable on this machine.") }
                    }
                    if model.conversationID != nil {
                        if let selected { Text(store.backendLabel(selected.id)) }
                    } else if !backends.isEmpty {
                        Picker("Agent", selection: $backend) {
                            if selected == nil { Text("Choose an agent").tag(backend) }
                            ForEach(backends) { entry in
                                HStack {
                                    ConversationBackendMark(backend: entry.id)
                                    if backends.count <= 3 { Text(store.backendLabel(entry.id)) }
                                }.tag(entry.id)
                            }
                        }.pickerStyle(.segmented)
                    }
                }
                Section("Model") {
                    Picker("Model", selection: Binding(get: { selection }, set: { selection = $0; Haptics.play(.selection) })) {
                        ForEach(selected?.availableModels.filter(\.enabled) ?? []) { item in Text(item.displayName ?? item.id).tag(item.id) }
                    }.pickerStyle(.inline).labelsHidden()
                }
                if !efforts.isEmpty {
                    Section("Reasoning") { Picker("Reasoning", selection: Binding(get: { effort }, set: { effort = $0; Haptics.play(.selection) })) { ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) } }.pickerStyle(.segmented) }
                }
                if let error { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.error) }
                Button {
                    model.backendKey = backend; model.selectedModel = selection; model.reasoningEffort = effort.isEmpty ? nil : effort
                    Haptics.play(.success); dismiss()
                } label: { Text("Use \(selection)\(effort.isEmpty ? "" : ", " + effort)").frame(maxWidth: .infinity, minHeight: 44) }
                    .listRowBackground(PanelsTheme.accent).foregroundStyle(PanelsTheme.ink).disabled(selected?.availableModels.contains { $0.enabled && $0.id == selection } != true)
            }.panelsScreen().navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                .task {
                    backend = model.backendKey ?? ""; selection = model.selectedModel ?? ""; effort = model.reasoningEffort ?? ""
                    do {
                        let catalog = try await store.client.conversationBackends(owner: owner)
                        backends = catalog.pickerChoices(lockedTo: model.conversationID == nil ? nil : backend)
                        loaded = true
                        if backend.isEmpty { backend = backends.first?.id ?? "" }
                        if selection.isEmpty { selection = selected?.defaultModelId ?? "" }
                    }
                    catch { self.error = error.localizedDescription }
                }
                .onChange(of: backend) { old, _ in if !old.isEmpty { Haptics.play(.selection); selection = selected?.defaultModelId ?? ""; effort = selected?.defaultReasoningEffort ?? "" } }
                .onChange(of: selection) { _, _ in if !efforts.contains(effort) { effort = efforts.first ?? "" } }
        }.presentationDragIndicator(.visible)
    }
}

extension View {
    func conversationNavigation(owner: ConversationOwner, conversationID: String?, refreshError: String? = nil, retry: (() async -> Void)? = nil, textEntry: ScreenTextEntryContext? = nil, passesKeyboard: Bool = true) -> some View {
        modifier(ConversationNavigation(owner: owner, conversationID: conversationID, refreshError: refreshError, retry: retry, textEntry: textEntry, passesKeyboard: passesKeyboard))
    }
}

#if DEBUG
/// Uses real detail pages with the existing loopback-only conversation test host.
struct ConversationDetailSmokeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [AppRoute] = []
    // Every pushed route reads these, as under AppShell.
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    var body: some View {
        RouteStack(path: $path) {
            List {
                NavigationLink("Ticket fixture", value: AppRoute.ticket("t_02zd37tz"))
                NavigationLink("Manager fixture", value: AppRoute.orchestrator("si_4chgag3w"))
                NavigationLink("Chief fixture", value: AppRoute.chief)
            }.panelsScreen()
        }
        .environment(savedReviewWork)
        .environment(reviewSession)
        .task(id: "\(store.baseURL.absoluteString):\(scenePhase == .active)") {
            if scenePhase == .active { await store.run() }
        }
    }
}

struct ConversationSmokeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var refreshError: String?
    @State private var path: [AppRoute] = []
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    var body: some View {
        RouteStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text("Chief of Staff").font(PanelsTheme.TypeScale.detailTitle)
                    Text("Keep the whole operation in view.").foregroundStyle(PanelsTheme.faint)
                    ForEach(0..<12) { Text("Worker \($0 + 1)").frame(maxWidth: .infinity, minHeight: 50, alignment: .leading); Divider() }
                    NavigationLink("Worker details") {
                        Text("Worker details").frame(maxWidth: .infinity, maxHeight: .infinity)
                            .panelsScreen().navigationTitle("Worker details")
                    }
                }.padding(.horizontal, 20)
            }.accessibilityIdentifier("conversation-page").panelsScreen().conversationNavigation(owner: .chief, conversationID: "stub", refreshError: refreshError, retry: refresh)
                .screenLoadState("Chief of Staff", hasContent: true, error: refreshError, retry: refresh)
                .task {
                    while !Task.isCancelled {
                        await refresh()
                        do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
                    }
                }
        }
        .environment(savedReviewWork)
        .environment(reviewSession)
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await Outbox.shared.run(api: store.client) }
        }
    }
    private func refresh() async {
        do { _ = try await store.client.chiefConversation(); refreshError = nil }
        catch { if !Task.isCancelled { refreshError = ServerReadFailure.note(error) } }
    }
}
#endif

struct ConversationCamera: UIViewControllerRepresentable {
    enum Capture { case photo(UIImage), video(URL), failure(String) }
    let completed: (Capture?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completed: completed) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera; picker.delegate = context.coordinator
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let completed: (Capture?) -> Void
        init(completed: @escaping (Capture?) -> Void) { self.completed = completed }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completed(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let video = info[.mediaURL] as? URL {
                // Keep the picker open until its movie has a private copy.
                let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    .appendingPathExtension(video.pathExtension)
                Task {
                    do {
                        try await Task.detached(priority: .userInitiated) {
                            try FileManager.default.copyItem(at: video, to: destination)
                        }.value
                        completed(.video(destination))
                    } catch { completed(.failure(error.localizedDescription)) }
                }
            } else if let image = info[.originalImage] as? UIImage { completed(.photo(image)) }
            else { completed(nil) }
        }
    }
}

extension ConversationThread {
    /// What became of the person's message, under its bubble. One that did not go out says
    /// "Not delivered · <reason>", offers Try again, and keeps the rest in "…".
    @ViewBuilder func ownMessageNote(_ row: ConversationRow, note: String) -> some View {
        let line = ConversationItemPresentation.undeliveredLine(note)
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            // The dot is part of the words, so it stays beside them when they wrap.
            Group {
                if line.failed {
                    Text("\(Text(Image(systemName: "circle.fill")).font(.system(size: 6)).foregroundStyle(PanelsTheme.Item.failure).baselineOffset(2))\u{2009}\u{2009}\(line.words)")
                } else { Text(line.words) }
            }
            .foregroundStyle(PanelsTheme.Item.system).multilineTextAlignment(.trailing)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(line.words)
            if line.failed, !readOnly {
                if let id = row.retryID {
                    Button("Try again") { Haptics.play(.tap); Task { await model.retry(id, to: owner, using: store.client) } }
                        .foregroundStyle(PanelsTheme.Item.action).frame(minHeight: 44)
                        .disabled(model.sending || model.preparingPhoto)
                        .accessibilityIdentifier("conversation.retry")
                }
                Menu {
                    if let id = row.editableID {
                        Button("Edit") { model.editFailed(id) }.accessibilityIdentifier("conversation.edit-failed")
                    }
                    if ConversationItemPresentation.offersAnotherModel(reason: row.body?.kind == "prompt_refused" ? row.body?.reason : nil, note: note) {
                        Button("Choose another model") { choosingModel = true }
                    }
                    Button("Copy error") { UIPasteboard.general.string = row.body?.refusalDetail ?? note }
                    if let id = row.failedID {
                        Button("Dismiss", role: .destructive) { model.removeFailed(id) }.accessibilityIdentifier("conversation.remove-failed")
                    }
                } label: {
                    ConversationItemIcon(mark: .icon(.dots)).foregroundStyle(PanelsTheme.Item.quiet)
                        .frame(width: 32, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("More actions for this message")
                .accessibilityIdentifier("conversation.message-menu")
            }
        }
        .panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
        .padding(.top, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(line.failed ? "conversation.refused" : "conversation.message-note")
    }
}
