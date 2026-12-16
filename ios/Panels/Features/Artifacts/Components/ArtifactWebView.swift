import SwiftUI
import WebKit

/// The page's own history, so the viewer's Back, Forward and edge swipe step through it.
@MainActor @Observable final class ArtifactBrowser {
    private(set) var canGoBack = false
    private(set) var canGoForward = false
    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []

    /// A rebuilt web view starts a new history.
    func attach(_ view: WKWebView) {
        webView = view
        canGoBack = view.canGoBack; canGoForward = view.canGoForward
        observations = [
            view.observe(\.canGoBack, options: [.new]) { [weak self] view, _ in
                Task { @MainActor [weak self, weak view] in if let view, view === self?.webView { self?.canGoBack = view.canGoBack } }
            },
            view.observe(\.canGoForward, options: [.new]) { [weak self] view, _ in
                Task { @MainActor [weak self, weak view] in if let view, view === self?.webView { self?.canGoForward = view.canGoForward } }
            },
        ]
    }
    func goBack() { webView?.goBack() }
    func goForward() { webView?.goForward() }
}

/// Loads managed HTML from its Panels URL with ordinary browser navigation. A page opened
/// offline from its saved copy loads through its page source instead. Pages on the Panels
/// server load here with Back; every other link leaves through `openExternal`.
struct ArtifactWebView: UIViewRepresentable {
    /// The artifact that was opened. Refresh returns to it, not to a page it moved to.
    let url: URL
    let baseURL: URL
    let browser: ArtifactBrowser
    /// Serves the saved copy when the page opened from it offline.
    var source: ArtifactPageSource? = nil
    var desktopPreview = false
    var reloadSignal = 0
    let failed: (String) -> Void
    let ready: () -> Void
    let reload: () -> Void
    let navigated: (URL) -> Void
    let openExternal: (URL) -> Void
    /// A swipe from the leading edge does what Back does. Hiding the system Back turns off the
    /// system swipe, so the page carries its own.
    let edgeSwipe: () -> Void
    /// The load of the artifact's own page failed; true when it could not reach the server.
    /// Other navigations, such as a followed link, never report here.
    var pageFailed: (Bool) -> Void = { _ in }
    /// A page finished: its address and the files it loaded (images, styles, scripts).
    var loaded: (URL, [URL]) -> Void = { _, _ in }

    func makeCoordinator() -> Coordinator { Coordinator(baseURL: baseURL, failed: failed, ready: ready, reload: reload, navigated: navigated, openExternal: openExternal, edgeSwipe: edgeSwipe, pageFailed: pageFailed, loaded: loaded) }
    func makeUIView(context: Context) -> ArtifactWebContainer {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        if let source { configuration.setURLSchemeHandler(source, forURLScheme: ArtifactPageSource.scheme) }
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.navigationDelegate = context.coordinator
        context.coordinator.observeNavigation(in: view)
        view.uiDelegate = context.coordinator
        view.scrollView.alwaysBounceVertical = true
        browser.attach(view)
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.refresh(_:)), for: .valueChanged)
        view.scrollView.refreshControl = refresh
        let container = ArtifactWebContainer(webView: view)
        let edge = UIScreenEdgePanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.swipedFromEdge(_:)))
        edge.edges = .left
        edge.delegate = context.coordinator
        container.addGestureRecognizer(edge)
        return container
    }
    func updateUIView(_ container: ArtifactWebContainer, context: Context) {
        container.desktopPreview = desktopPreview
        if context.coordinator.url != url {
            context.coordinator.url = url
            context.coordinator.reloadSignal = reloadSignal
            context.coordinator.pageNavigation = container.webView.load(URLRequest(url: url))
        } else if context.coordinator.reloadSignal != reloadSignal {
            context.coordinator.reloadSignal = reloadSignal
            // Refresh reloads the artifact that was opened, in the same view, so Back still works.
            let view = container.webView
            context.coordinator.pageNavigation = view.url == url ? view.reload() : view.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, UIGestureRecognizerDelegate {
        var url: URL?
        let baseURL: URL
        var reloadSignal = 0
        /// The navigation that loads the artifact's own page.
        weak var pageNavigation: WKNavigation?
        weak var mainView: WKWebView?
        private var urlObservation: NSKeyValueObservation?
        func observeNavigation(in view: WKWebView) {
            mainView = view
            urlObservation = view.observe(\.url, options: [.new]) { [weak self] _, change in
                guard let url = change.newValue ?? nil else { return }
                Task { @MainActor [weak self] in self?.navigated(url) }
            }
        }
        private var downloads: [ObjectIdentifier: URL] = [:]
        private weak var hostView: WKWebView?
        let failed: (String) -> Void
        let ready: () -> Void
        let reload: () -> Void
        let navigated: (URL) -> Void
        let openExternal: (URL) -> Void
        let edgeSwipe: () -> Void
        let pageFailed: (Bool) -> Void
        let loaded: (URL, [URL]) -> Void
        @objc func refresh(_ control: UIRefreshControl) { reload(); control.endRefreshing() }
        @objc func swipedFromEdge(_ gesture: UIScreenEdgePanGestureRecognizer) {
            guard gesture.state == .ended, let view = gesture.view else { return }
            let moved = gesture.translation(in: view), speed = gesture.velocity(in: view)
            guard moved.x > abs(moved.y) else { return }
            if moved.x > 60 || speed.x > 500 { edgeSwipe() }
        }
        /// The edge swipe starts only on a mostly sideways drag, and only while the page is
        /// scrolled to its left edge. A wide or zoomed page scrolls sideways first.
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let edge = gestureRecognizer as? UIScreenEdgePanGestureRecognizer, let view = edge.view else { return true }
            let speed = edge.velocity(in: view)
            guard speed.x > abs(speed.y) else { return false }
            guard let scroll = mainView?.scrollView else { return true }
            return scroll.contentOffset.x <= -scroll.adjustedContentInset.left + 1
        }
        /// The page keeps its own scrolling and taps while the edge swipe watches.
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
        init(baseURL: URL, failed: @escaping (String) -> Void, ready: @escaping () -> Void, reload: @escaping () -> Void, navigated: @escaping (URL) -> Void, openExternal: @escaping (URL) -> Void, edgeSwipe: @escaping () -> Void,
             pageFailed: @escaping (Bool) -> Void, loaded: @escaping (URL, [URL]) -> Void) {
            self.baseURL = baseURL; self.failed = failed; self.ready = ready; self.reload = reload; self.navigated = navigated; self.openExternal = openExternal; self.edgeSwipe = edgeSwipe
            self.pageFailed = pageFailed; self.loaded = loaded
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            let route = navigationAction.request.url.map {
                ArtifactLink.route($0, baseURL: baseURL, inPage: navigationAction.targetFrame?.isMainFrame ?? true,
                                   tapped: navigationAction.navigationType == .linkActivated)
            } ?? .stay
            if route != .stay {
                if route == .outside, let url = navigationAction.request.url { openExternal(url) }
                decisionHandler(.cancel)
            } else {
                decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
            }
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
            decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
        }
        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            hostView = webView
            download.delegate = self
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            hostView = webView
            download.delegate = self
        }
        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("artifact-download-\(UUID().uuidString)", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let destination = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
                downloads[ObjectIdentifier(download)] = destination
                completionHandler(destination)
            } catch { failed(error.localizedDescription); completionHandler(nil) }
        }
        func downloadDidFinish(_ download: WKDownload) {
            guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)),
                  let hostView, let presenter = presenter(for: hostView) else { return }
            let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = hostView
            share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            presenter.present(share, animated: true)
        }
        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let url = downloads.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            Haptics.play(.error)
            failed(error.localizedDescription)
        }
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            // A new window follows the same rule as a link: a Panels page loads here, with Back.
            // A blank, data or blob window has no page to load, so the artifact stays.
            guard navigationAction.targetFrame == nil, let url = navigationAction.request.url else { return nil }
            switch ArtifactLink.route(url, baseURL: baseURL, inPage: true, tapped: navigationAction.navigationType == .linkActivated) {
            case .outside: openExternal(url)
            case .stay where ArtifactLink.isWeb(url): webView.load(navigationAction.request)
            case .stay, .blocked: break
            }
            return nil
        }
        private func presenter(for webView: WKWebView) -> UIViewController? {
            var current = webView.window?.rootViewController
            while let presented = current?.presentedViewController { current = presented }
            return current
        }
        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(); return }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(false); return }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(nil); return }
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if let note = ServerReadFailure.note(error) { failed(note) }
            pageFailure(navigation, error)
        }
        private func pageFailure(_ navigation: WKNavigation?, _ error: Error) {
            guard let navigation, navigation === pageNavigation, (error as NSError).code != NSURLErrorCancelled else { return }
            pageFailed(ServerReadFailure.isPassing(error))
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if let note = ServerReadFailure.note(error) { failed(note) }
            pageFailure(navigation, error)
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if webView === mainView, let url = webView.url {
                navigated(url)
                // Fetches and beacons are the page's own requests, never files to keep.
                let script = "performance.getEntriesByType('resource').filter(e => !['fetch', 'xmlhttprequest', 'beacon'].includes(e.initiatorType)).map(e => e.name)"
                webView.evaluateJavaScript(script) { [weak self] result, _ in
                    let files = (result as? [String] ?? []).compactMap(URL.init(string:))
                    self?.loaded(url, files)
                }
            }
            ready()
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed("The preview stopped. Try loading it again.") }
    }
}

final class ArtifactWebContainer: UIView {
    let webView: WKWebView
    var desktopPreview = false { didSet { setNeedsLayout() } }
    init(webView: WKWebView) {
        self.webView = webView
        super.init(frame: .zero)
        clipsToBounds = true
        addSubview(webView)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layoutSubviews() {
        super.layoutSubviews()
        let width = desktopPreview ? max(bounds.width, 1024) : bounds.width
        let scale = width > 0 ? bounds.width / width : 1
        webView.transform = .identity
        webView.frame = CGRect(x: 0, y: 0, width: width, height: scale > 0 ? bounds.height / scale : bounds.height)
        webView.layer.anchorPoint = CGPoint(x: 0, y: 0)
        webView.layer.position = .zero
        webView.transform = CGAffineTransform(scaleX: scale, y: scale)
    }
}
