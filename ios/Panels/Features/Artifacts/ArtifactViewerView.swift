import SwiftUI
import QuickLook
import PDFKit
import AVKit

struct ArtifactViewerView: View {
    let owner: ArtifactOwner
    let path: String
    let title: String
    let dock: ArtifactDock
    @State private var conversationID: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var document: ArtifactDocument?
    @State private var htmlURL: URL?
    @State private var currentHTMLURL: URL?
    @State private var shareURL: URL?
    @State private var shareDocument: ArtifactDocument?
    @State private var isPreparingShare = false
    @State private var shareError: String?
    @State private var image: UIImage?
    @State private var error: String?
    @State private var isLoading = true
    @State private var showLoading = false
    @State private var sharePresented = false
    @Environment(\.openRoute) private var openRoute
    @State private var loadVersion = 0
    @State private var renderVersion = 0
    @State private var htmlReloadSignal = 0
    @State private var webReady = false
    @State private var desktopPreview = false
    /// Serves an HTML page's saved copy, only while the page opened from it offline.
    @State private var pageSource: ArtifactPageSource?
    /// Set once this viewer read the server's file. Until then the next connection reads again.
    @State private var isFresh = false
    /// The server's page failed to load, so the next load builds it again.
    @State private var serverPageFailed = false
    /// The HTML page's own history, which Back, Forward and the edge swipe step through.
    @State private var browser = ArtifactBrowser()
    private var target: ArtifactTarget { .init(owner: owner, path: path, title: title) }
    private var isPage: Bool { target.kind == .html }
    /// The page on screen: the artifact, or where a link in it went, as a browser shows it.
    private var pageURL: URL { currentHTMLURL ?? target.previewURL(baseURL: store.baseURL) }
    private var pageName: String {
        let name = (path as NSString).lastPathComponent
        guard let currentHTMLURL, currentHTMLURL.path != htmlURL?.path else { return name }
        let last = currentHTMLURL.lastPathComponent
        return last.isEmpty || last == "/" ? currentHTMLURL.host ?? name : last
    }

    /// The conversation whose composer sits below, when the dock is a conversation's.
    private var activeConversationOwner: ConversationOwner? {
        if case .conversation(let owner) = dock { return owner }
        return nil
    }

    private var hasPreview: Bool { document != nil || webReady }
    /// A saved copy or a read file is on screen, so a failed read says nothing.
    private var hasContent: Bool { document != nil || pageSource != nil }
    /// A read that could not reach the server leaves no error, so the quiet placeholder stays.
    private var waitingForPreview: Bool { isLoading || (!hasPreview && error == nil) }

    var body: some View {
        ScreenTextEntryScope { textEntry in artifactContent(textEntry: textEntry) }
    }

    private func artifactContent(textEntry: ScreenTextEntryContext) -> some View {
        VStack(spacing: 0) {
            if let htmlURL {
                htmlContent(htmlURL)
            } else if let document {
                content(document)
                    .environment(\.openURL, OpenURLAction { url in follow(url, textEntry: textEntry); return .handled })
            } else if let error {
                ContentUnavailableView {
                    Label("Couldn't open artifact", systemImage: "doc.badge.ellipsis")
                } description: { Text(error).textSelection(.enabled) } actions: {
                    Button("Try again") { loadVersion += 1 }.buttonStyle(.bordered)
                }
            } else {
                Color.clear.overlay { if showLoading { RingSpinner("Opening artifact…") } }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // A page that never drew has no saved copy to keep; a failed reload says nothing.
            if let error, htmlURL != nil, !hasPreview {
                LoadErrorView(message: error) { reloadPreview() }
                    .padding(.horizontal, PanelsTheme.Space.lg).background(PanelsTheme.surface)
            }
        }
        .modifier(ArtifactDockSurface(dock: dock, conversationID: conversationID, textEntry: textEntry))
        .panelsScreen()
        .navigationTitle(pageName)
        .navigationBarTitleDisplayMode(.inline)
        // An HTML page has pages inside it, so Back steps through them before it closes the viewer.
        .navigationBarBackButtonHidden(isPage)
        .toolbar {
            // Read here, where the toolbar is built, so a change rebuilds the menu. The menu's
            // own items are built later and would keep a stale Forward.
            let canGoForward = browser.canGoForward
            if isPage {
                ToolbarItem(placement: .topBarLeading) {
                    Button { back() } label: { Image(systemName: "chevron.backward") }
                        .accessibilityLabel("Back")
                }
            }
            ToolbarItem(placement: .principal) {
                PanelsSelectableText(pageName, font: .preferredFont(forTextStyle: .subheadline), color: UIColor(PanelsTheme.text), lineLimit: 1)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if isPage {
                        Button("Forward", systemImage: "chevron.forward") { browser.goForward() }.disabled(!canGoForward)
                    }
                    Button("Refresh", systemImage: "arrow.clockwise") { reloadPreview() }.disabled(isLoading)
                    Button("Open in Safari", systemImage: "safari") { UIApplication.shared.open(pageURL) }
                    Button("Copy link", systemImage: "link") { UIPasteboard.general.url = pageURL; Haptics.success() }
                    Button("Share", systemImage: "square.and.arrow.up") { Task { await share() } }
                        .disabled((document == nil && htmlURL == nil) || isPreparingShare)
                } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Artifact actions")
            }
        }
        .alert("Couldn’t share artifact", isPresented: Binding(
            get: { shareError != nil }, set: { if !$0 { shareError = nil } }
        )) {
            Button("OK", role: .cancel) { shareError = nil }
        } message: { Text(shareError ?? "").textSelection(.enabled) }
        .sheet(isPresented: $sharePresented) {
            if let shareDocument { ArtifactShareSheet(document: shareDocument).presentationDetents([.medium, .large]) }
            else if let shareURL { ArtifactURLShareSheet(url: shareURL).presentationDetents([.medium, .large]) }
        }
        .task(id: store.baseURL.absoluteString + "|" + String(describing: activeConversationOwner)) {
            guard let activeConversationOwner else { return }
            let generation = store.resources.admissionGeneration
            do {
                let resolved: String?
                switch activeConversationOwner {
                case .ticket(let id): resolved = try await store.resources.read(TicketResources.detail(id)).detail.conversationId
                case .manager(let id): resolved = try await store.resources.read(ManagerResources.detail(id)).manager.conversationId
                case .goal: return
                case .chief: resolved = try await store.client.chiefConversation().conversationId
                }
                guard !Task.isCancelled, generation == store.resources.admissionGeneration else { return }
                conversationID = resolved
            } catch {
                guard !Task.isCancelled, generation == store.resources.admissionGeneration else { return }
                conversationID = nil
            }
        }
        // A page on its copy goes back to the server's page once the app follows it again.
        .onChange(of: store.connection) { _, connection in
            if connection == "Following changes", pageSource != nil, let remote = try? store.client.artifactURL(target) { showServerPage(remote) }
        }
        // Until the server's file was read, the next connection reads again.
        .task(id: "\(target.id)|\(loadVersion)|\(isFresh ? 0 : store.connectionSession)") { await load() }
        .task(id: waitingForPreview) {
            showLoading = false
            if waitingForPreview {
                try? await Task.sleep(for: .milliseconds(200))
                if !Task.isCancelled && waitingForPreview { showLoading = true }
            }
        }
    }

    private func htmlContent(_ url: URL) -> some View {
        VStack(spacing: 0) {
            Picker("Preview width", selection: $desktopPreview) {
                Text("Phone width").tag(false)
                Text("Fit desktop").tag(true)
            }.pickerStyle(.segmented).padding(PanelsTheme.Space.md)
                .accessibilityIdentifier("artifact-preview-width")
            ArtifactWebView(url: pageSource?.pageURL ?? url, baseURL: store.baseURL, browser: browser, source: pageSource, desktopPreview: desktopPreview, reloadSignal: htmlReloadSignal, failed: { error = $0 }, ready: { webReady = true; if pageSource == nil { isFresh = true } }, reload: { reloadPreview() }, navigated: { currentHTMLURL = pageSource?.remote($0) ?? $0 }, openExternal: { UIApplication.shared.open($0) }, edgeSwipe: { back() },
                            pageFailed: { passing in serverPageFailed = true; if passing { Task { await openCopy() } } }, loaded: { saveCopy(page: $0, files: $1) })
                .id(renderVersion)
                .overlay { if !webReady && showLoading { RingSpinner("Opening preview…").padding().background(PanelsTheme.surface, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md)) } }
        }
    }

    @ViewBuilder private func content(_ document: ArtifactDocument) -> some View {
        switch target.kind {
        case .markdown where document.text != nil:
            ArtifactMarkdownView(source: document.text!, baseURL: document.remoteURL).panelsRefreshable { await load() }
        case .text where document.text != nil:
            ScrollView {
                PanelsSelectableText(document.text!, font: .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular), color: UIColor(PanelsTheme.text))
                    .frame(maxWidth: .infinity, alignment: .leading).padding(PanelsTheme.Space.lg)
            }.panelsRefreshable { await load() }
        case .image:
            if let image { ArtifactImageView(image: image).id(renderVersion) }
            else { fallback(document) }
        default: fallback(document)
        }
    }
    @ViewBuilder private func fallback(_ document: ArtifactDocument) -> some View {
        if path.lowercased().hasSuffix(".pdf") { ArtifactPDFView(url: document.localURL).id(renderVersion) }
        else if ["mp4", "mov", "m4v", "mp3", "m4a", "wav"].contains((path as NSString).pathExtension.lowercased()) {
            ArtifactMediaView(url: document.localURL).id(renderVersion)
        } else if QLPreviewController.canPreview(document.localURL as NSURL) { ArtifactSystemPreview(document: document).id(renderVersion) }
        else {
            ContentUnavailableView {
                Label(document.localURL.lastPathComponent, systemImage: "doc")
            } description: { Text("Share this file to open it in another app.").textSelection(.enabled) } actions: {
                Button("Share file") { Task { await share() } }.buttonStyle(.bordered)
            }
        }
    }
    /// Back, and the swipe from the edge: a step back inside the page, or on its first page, close.
    private func back() { if browser.canGoBack { browser.goBack() } else { dismiss() } }
    /// A link in a Markdown or text artifact. A Panels screen opens in the app, on top of
    /// the artifact, so Back returns to it. A Review link, with or without a Ticket, opens Review.
    private func follow(_ url: URL, textEntry: ScreenTextEntryContext) {
        let url = url.absoluteURL, baseURL = store.baseURL
        if ArtifactTarget.isRetiredGoalURL(url, baseURL: baseURL) { return }
        if let screen = ArtifactLink.screen(url, baseURL: baseURL) {
            let route: AppRoute
            switch screen {
            case .ticket(let id): route = .ticket(id)
            case .goal(let id): route = .goal(id)
            case .orchestrator(let id): route = .orchestrator(id)
            case .chief: route = .chief
            case .review:
                // Review is a destination, not a page: it opens as a notification opens it.
                guard let server = NotificationRouting.origin(baseURL.absoluteString) else { UIApplication.shared.open(url); return }
                textEntry.endEditingBeforeNavigation {
                    NotificationController.shared.pendingOpen = NotificationOpen(id: UUID(), serverURL: server, destination: screen)
                }
                return
            }
            textEntry.endEditingBeforeNavigation { openRoute(route) }
        } else if let target = ArtifactTarget.from(url, baseURL: baseURL) {
            if target.id != self.target.id { textEntry.endEditingBeforeNavigation { openRoute(.artifact(target, dock: dock)) } }
        } else if ArtifactLink.isWeb(url) || ArtifactLink.leavesViewer(url, baseURL: baseURL) { UIApplication.shared.open(url) }
    }
    private func share() async {
        isPreparingShare = true
        defer { isPreparingShare = false }
        do {
            shareDocument = nil; shareURL = nil
            if let currentHTMLURL, currentHTMLURL != htmlURL {
                if currentHTMLURL.query == nil, currentHTMLURL.fragment == nil,
                   let currentTarget = ArtifactTarget.from(currentHTMLURL, baseURL: store.baseURL) {
                    shareDocument = try await store.client.artifactDocument(currentTarget)
                } else { shareURL = currentHTMLURL }
            } else if let document { shareDocument = document }
            else if pageSource != nil, let saved = await store.client.savedArtifactDocument(target) { shareDocument = saved }
            else { shareDocument = try await store.client.artifactDocument(target) }
            sharePresented = true
        } catch {
            shareError = error.localizedDescription
            Haptics.error()
        }
    }
    private func reloadPreview() {
        if htmlURL != nil {
            error = nil; webReady = false; htmlReloadSignal += 1
            // A page on its copy also checks the server, which loads in its place if it changed.
            if pageSource != nil { loadVersion += 1 }
        } else { loadVersion += 1 }
    }
    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            // A page is fresh once the server's page draws, or its copy was checked whole.
            if target.kind == .html { try await loadPage(); return }
            htmlURL = nil; currentHTMLURL = nil
            try await loadArtifact(target, client: store.client, shown: document) { result in
                let image = target.kind == .image ? await Task.detached(priority: .userInitiated) {
                    UIImage(contentsOfFile: result.localURL.path)
                }.value : nil
                try Task.checkCancellation()
                self.image = image
                document = result; error = nil; webReady = false; renderVersion += 1
            }
            isFresh = true
        } catch {
            // The server no longer has this artifact: its answer replaces the copy.
            if (error as? APIError)?.status == 404 { document = nil; image = nil }
            if !Task.isCancelled, !hasContent, let note = ServerReadFailure.note(error) {
                self.error = note
                Haptics.error()
            }
        }
    }
    /// The page loads from the server exactly as before, and its copy is saved beside it.
    /// Only when that load cannot reach the server, or the app already knows it is offline,
    /// does a page with a copy open from it. Back online, the server's page takes over again.
    private func loadPage() async throws {
        document = nil
        let remote = try store.client.artifactURL(target)
        if pageSource != nil {
            if store.connection == "Following changes" { showServerPage(remote) }
            return
        }
        if store.connection == "Reconnecting", await openCopy() { return }
        // A server page still loading or already drawn is left alone.
        if htmlURL == remote, !serverPageFailed { return }
        showServerPage(remote)
    }
    private func showServerPage(_ remote: URL) {
        pageSource = nil; serverPageFailed = false; htmlURL = remote; currentHTMLURL = remote
        error = nil; webReady = false; renderVersion += 1
    }
    /// Opens the page's saved copy, when there is one. True when it did.
    @discardableResult private func openCopy() async -> Bool {
        guard pageSource == nil, let remote = try? store.client.artifactURL(target),
              let source = ArtifactPageSource(client: store.client, target: target),
              await ArtifactCopies.shared.open(server: LocalStore.server(store.baseURL), id: target.id) != nil,
              pageSource == nil else { return false }
        pageSource = source; htmlURL = remote; currentHTMLURL = remote
        error = nil; webReady = false; renderVersion += 1
        return true
    }
    /// The server's page finished: save it and the files it loaded, off the main thread.
    private func saveCopy(page: URL, files: [URL]) {
        guard pageSource == nil, let remote = try? store.client.artifactURL(target), page.path == remote.path else { return }
        let client = store.client, target = target
        Task.detached(priority: .utility) { _ = await client.refreshPageCopy(target, files: files) }
    }
}

struct ArtifactPDFView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView(); view.autoScales = true; view.displayMode = .singlePageContinuous
        view.backgroundColor = UIColor(PanelsTheme.surface); view.document = PDFDocument(url: url)
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}
}
struct ArtifactMediaView: View {
    @State private var player: AVPlayer
    init(url: URL) { _player = State(initialValue: AVPlayer(url: url)) }
    var body: some View { VideoPlayer(player: player).background(.black).onDisappear { player.pause() } }
}

/// The dock below the artifact: the conversation's composer, or the Review card's own controls.
private struct ArtifactDockSurface: ViewModifier {
    let dock: ArtifactDock
    let conversationID: String?
    let textEntry: ScreenTextEntryContext
    @ViewBuilder func body(content: Content) -> some View {
        switch dock {
        case .conversation(let owner): content.conversationNavigation(owner: owner, conversationID: conversationID, textEntry: textEntry)
        case .reviewProposal(let itemID): content.modifier(ReviewArtifactDock(itemID: itemID, isMessage: false))
        case .reviewMessage(let itemID): content.modifier(ReviewArtifactDock(itemID: itemID, isMessage: true))
        }
    }
}
