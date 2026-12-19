import SwiftUI
import UIKit

/// A separate scene window covers sheets as well as the navigation stack, without
/// dismissing either. The app's stream and durable outbox remain mounted beneath it.
@MainActor struct ServerConnectionCoverPresenter: UIViewRepresentable {
    let store: AppStore
    let updateRequired: Bool
    let update: PanelsUpdateCover?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shown: Bool { updateRequired || update != nil || store.homeCompatibility.requiresUpdate || store.serverConnection.isCovered }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WindowAnchor {
        let anchor = WindowAnchor()
        anchor.isUserInteractionEnabled = false
        anchor.onWindowChange = { [weak coordinator = context.coordinator] window in
            coordinator?.attach(to: window)
        }
        return anchor
    }

    func updateUIView(_ view: WindowAnchor, context: Context) {
        context.coordinator.update(store: store, updateRequired: updateRequired, update: update,
                                   reduceMotion: reduceMotion, shown: shown)
        context.coordinator.attach(to: view.window)
    }

    static func dismantleUIView(_ view: WindowAnchor, coordinator: Coordinator) {
        view.onWindowChange = nil
        coordinator.hide()
    }

    final class WindowAnchor: UIView {
        var onWindowChange: ((UIWindow?) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            onWindowChange?(window)
        }
    }

    @MainActor final class Coordinator {
        private weak var anchorWindow: UIWindow?
        private weak var previousKeyWindow: UIWindow?
        private var coverWindow: UIWindow?
        private var hosting: UIHostingController<ServerConnectionCoverRoot>?
        private var hiddenWindows: [(window: UIWindow, wasHidden: Bool)] = []
        private var store: AppStore?
        private var updateRequired = false
        private var update: PanelsUpdateCover?
        private var reduceMotion = false
        private var shown = false
        private var fade: UIViewPropertyAnimator?

        func update(store: AppStore, updateRequired: Bool, update: PanelsUpdateCover?, reduceMotion: Bool, shown: Bool) {
            let fadeOut = self.update != nil && !updateRequired && !reduceMotion
            self.store = store
            self.updateRequired = updateRequired
            self.update = update
            self.reduceMotion = reduceMotion
            self.shown = shown
            if shown { presentIfNeeded() }
            else if fadeOut { fadeAway() }
            else if fade == nil || reduceMotion || updateRequired { hide() }
        }

        func attach(to window: UIWindow?) {
            guard let window else { return }
            if anchorWindow !== window {
                hide()
                anchorWindow = window
            }
            if shown { presentIfNeeded() }
        }

        private func presentIfNeeded() {
            guard shown, let store, let scene = anchorWindow?.windowScene else {
                hide()
                return
            }
            let root = ServerConnectionCoverRoot(store: store, updateRequired: updateRequired, update: update)
            if let hosting {
                if let fade, let window = coverWindow {
                    if reduceMotion || updateRequired {
                        fade.stopAnimation(true)
                        self.fade = nil
                        window.alpha = 1
                    } else {
                        fade.isReversed = window.alpha == 0
                    }
                }
                hosting.rootView = root
                return
            }
            previousKeyWindow = scene.windows.first(where: \.isKeyWindow)
            // End editing before another window becomes key. Draft owners keep the text.
            anchorWindow?.endEditing(true)
            hiddenWindows = scene.windows.map { ($0, $0.accessibilityElementsHidden) }
            for (window, _) in hiddenWindows { window.accessibilityElementsHidden = true }
            let hosting = UIHostingController(rootView: root)
            hosting.view.accessibilityViewIsModal = true
            let window = UIWindow(windowScene: scene)
            window.windowLevel = .alert + 1
            window.rootViewController = hosting
            window.accessibilityViewIsModal = true
            self.hosting = hosting
            coverWindow = window
            let fadeIn = update != nil && !updateRequired && !reduceMotion
            if fadeIn { window.alpha = 0 }
            window.makeKeyAndVisible()
            if fadeIn { animate(window, to: 1) }
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }

        private func fadeAway() {
            guard let window = coverWindow else { return }
            if let fade {
                fade.isReversed = window.alpha == 1
            } else {
                animate(window, to: 0)
            }
        }

        private func animate(_ window: UIWindow, to alpha: CGFloat) {
            let animator = PanelsSpring.colour.animator()
            fade = animator
            animator.addAnimations { window.alpha = alpha }
            animator.addCompletion { [weak self] _ in
                guard let self, self.coverWindow === window else { return }
                self.fade = nil
                if !self.shown { self.hide() }
            }
            animator.startAnimation()
        }

        func hide() {
            guard let window = coverWindow else { return }
            fade?.stopAnimation(true)
            fade = nil
            window.isHidden = true
            window.rootViewController = nil
            coverWindow = nil
            hosting = nil
            for (window, wasHidden) in hiddenWindows { window.accessibilityElementsHidden = wasHidden }
            hiddenWindows = []
            previousKeyWindow?.makeKey()
            previousKeyWindow = nil
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
    }
}

private struct ServerConnectionCoverRoot: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    let store: AppStore
    let updateRequired: Bool
    let update: PanelsUpdateCover?

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                Group {
                    if updateRequired {
                        ContentUnavailableView {
                            Label {
                                MoreUnavailableText(text: NativeBuildGate.message)
                            } icon: { Image(systemName: "arrow.down.app") }
                        } description: {
                            MoreUnavailableText(text: "Your drafts and pending messages stay on this device.", secondary: true)
                        } actions: {
                            Link("Open TestFlight", destination: URL(string: "itms-beta://")!)
                                .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                        }
                        .accessibilityIdentifier("ios-update-required")
                    } else if let update {
                        NativeUpdateCover(store: store, update: update)
                    } else if store.homeCompatibility.requiresUpdate {
                        HomeCompatibilityCover(store: store)
                    } else {
                        ServerUnreachableView(retry: { await store.pull() }, continueOffline: store.serverConnection.continueOffline)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .background(PanelsTheme.surface.ignoresSafeArea())
        }
        .foregroundStyle(PanelsTheme.text)
        .tint(PanelsTheme.accent)
        .preferredColorScheme(appearance.scheme)
    }
}

private struct HomeCompatibilityCover: View {
    let store: AppStore
    @State private var editingAddress = false

    var body: some View {
        ContentUnavailableView {
            Label(HomeCompatibility.message, systemImage: "arrow.down.circle")
        } description: {
            MoreUnavailableText(text: "This iPhone app needs a newer home. Your drafts and pending messages stay on this device.", secondary: true)
        } actions: {
            VStack(spacing: 12) {
                if let status = store.updateStatus, status.isOffered, store.updateConnected {
                    if status.phoneIsBehind(Int(NativeBuildGate.build)) {
                        Link(status.copy.phone.testflight, destination: URL(string: "itms-beta://")!)
                            .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                    }
                    HomeInstallButton(store: store, status: status)
                        .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                } else {
                    Button("Check for an update") { Task { await store.pull() } }
                        .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                }
                if let error = store.updateActions.error ?? store.updateResource.error {
                    MoreUnavailableText(text: error, secondary: true)
                }
                Button("Change home address") { editingAddress = true }
                    .buttonStyle(.bordered)
            }
        }
        .accessibilityIdentifier("home-update-required")
        .sheet(isPresented: $editingAddress) {
            ServerAddressSheet(initialAddress: store.baseURL.absoluteString) { store.configure(baseURL: $0) }
        }
    }
}

private struct ServerUnreachableView: View {
    let retry: () async -> Void
    let continueOffline: () -> Void
    @State private var retrying = false

    var body: some View {
        ContentUnavailableView {
            Label {
                MoreUnavailableText(text: "Panels can’t reach the server.")
            } icon: { Image(systemName: "network.slash") }
        } description: {
            MoreUnavailableText(text: "Check that Tailscale is connected.", secondary: true)
        } actions: {
            VStack(spacing: 12) {
                Button {
                    guard !retrying else { return }
                    retrying = true
                    Task {
                        await retry()
                        retrying = false
                    }
                } label: {
                    Text(retrying ? "Retrying…" : "Try again").frame(minHeight: 32)
                }
                .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                .disabled(retrying)
                .accessibilityIdentifier("server-unreachable.retry")
                Button("Open Tailscale") {
                    let app = URL(string: "tailscale://")!
                    let store = URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!
                    UIApplication.shared.open(UIApplication.shared.canOpenURL(app) ? app : store)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("server-unreachable.tailscale")
                Button("Continue offline", action: continueOffline)
                    .buttonStyle(.plain)
                    .foregroundStyle(PanelsTheme.muted)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("server-unreachable.offline")
            }
        }
    }
}
