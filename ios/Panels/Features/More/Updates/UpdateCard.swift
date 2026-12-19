import SwiftUI

/// The server's update appears here until the owner confirms it or a restart starts.
struct UpdatesView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            if let status = store.updateStatus {
                let copy = status.copy
                if status.isOffered {
                    let behind = status.phoneIsBehind(Int(NativeBuildGate.build))
                    Section {
                        summary(status.offerTitle, lead: behind ? copy.phone.behind : copy.confirm.lead)
                        if behind {
                            Link(copy.phone.testflight, destination: URL(string: "itms-beta://")!)
                                .accessibilityIdentifier("updates.testflight")
                        }
                        else { HomeInstallButton(store: store, status: status) }
                    }.listRowBackground(PanelsTheme.raised)
                    if behind {
                        Section { HomeInstallButton(store: store, status: status) }.listRowBackground(PanelsTheme.raised)
                    }
                } else if status.state == "failed" {
                    Section {
                        summary(copy.failed.title, lead: status.card?.experience?.failure?.previousVersionAvailable == true ? copy.failed.restored : "")
                        if status.canRetryServer {
                            updateAction(copy.failed.retry, id: "updates.retry-server", action: .retryServer, status: status)
                        }
                    }.listRowBackground(PanelsTheme.raised)
                } else if status.machineFailure == nil {
                    Section {
                        if status.state == "updating" {
                            summary(copy.updating.title, lead: "")
                        } else if status.state == "check_unavailable" || status.state == "not_checked" {
                            summary(status.title, lead: status.card?.detail ?? "")
                        } else {
                            summary(copy.current, lead: "")
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
                if let failure = status.machineFailure {
                    Section {
                        summary(failure.phoneTitle, lead: failure.phoneLead)
                        if failure.canRetry {
                            updateAction(copy.failed.retry, id: "updates.retry-machines", action: .retryMachines, status: status)
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
            } else {
                Section {
                    summary(store.updateFailure == nil ? "Connecting to Panels" : "Update status unavailable", lead: "")
                    Button("Try now") { Task { await store.updateResource.refresh() } }
                }.listRowBackground(PanelsTheme.raised)
            }
            if let error = store.updateActions.error {
                MoreSelectableText(error, style: .footnote, color: PanelsTheme.error)
                    .accessibilityIdentifier("updates.error")
            }
        }
        .accessibilityIdentifier("updates.card")
        .panelsNavigationTitle("Updates").panelsScreen()
    }

    private func summary(_ title: String, lead: String) -> some View {
        VStack(spacing: PanelsTheme.Space.xs) {
            UpdateAppIcon(size: 60)
                .padding(.bottom, PanelsTheme.Space.sm)
            Text(title).font(.headline).foregroundStyle(PanelsTheme.strong)
            if !lead.isEmpty {
                Text(lead).font(.footnote).foregroundStyle(PanelsTheme.faint)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, PanelsTheme.Space.lg)
    }

    private func updateAction(_ title: String, id: String, action: PanelsUpdateAction, status: PanelsUpdateStatus) -> some View {
        Button(title) { store.runUpdate(action, status: status) }
            .accessibilityIdentifier(id)
            .disabled(!store.updateConnected || store.updateActions.busy(status))
    }
}

struct HomeInstallButton: View {
    let store: AppStore
    let status: PanelsUpdateStatus
    @State private var offer: PanelsUpdateStatus?

    var body: some View {
        Button(status.copy.phone.update) { offer = status }
            .accessibilityIdentifier("updates.install")
            .disabled(!store.updateConnected || store.updateActions.busy(status))
            .alert(offer?.copy.confirm.title ?? "", isPresented: Binding(
                get: { offer != nil }, set: { if !$0 { offer = nil } }
            ), presenting: offer) { status in
                Button(status.copy.confirm.cancel, role: .cancel) { offer = nil }
                Button(status.copy.confirm.action) { store.runUpdate(.install, status: status) }
            } message: { status in
                Text(status.confirmationMessage)
            }
    }
}

struct UpdateAppIcon: View {
    let size: CGFloat

    var body: some View {
        Image("update-app-icon")
            .resizable()
            .frame(width: size, height: size)
            .clipShape(.rect(cornerRadius: size * 0.23))
            .accessibilityHidden(true)
    }
}

struct NativeUpdateCover: View {
    let store: AppStore
    let update: PanelsUpdateCover
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: PanelsTheme.Space.xs) {
            UpdateAppIcon(size: 64)
                .padding(.bottom, PanelsTheme.Space.lg)
            Text(update.title)
                .font(.title2.weight(.semibold))
                .foregroundStyle(PanelsTheme.strong)
                .contentTransition(.opacity)
                // Fade the words without sliding the icon across the title as the stack grows.
                .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: update.title)
                .accessibilityAddTraits(.isHeader)
            if !update.lead.isEmpty {
                Text(update.lead).foregroundStyle(PanelsTheme.faint).contentTransition(.opacity)
                    .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: update.lead)
            }
            if let detail = update.detail, !detail.isEmpty {
                Text(detail).font(.footnote).foregroundStyle(PanelsTheme.faint).textSelection(.enabled)
            }
            if update.phase == .failed {
                if let proceed = update.proceed {
                    Button(proceed) { store.updateActions.proceed(store.updateStatus) }
                        .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                        .buttonBorderShape(.capsule)
                        .padding(.top, PanelsTheme.Space.lg)
                        .accessibilityIdentifier("updates.continue")
                }
                if let retry = update.retry, let status = store.updateStatus {
                    Button(retry) { store.runUpdate(.retryServer, status: status) }
                        .buttonStyle(.borderless)
                        .padding(.top, PanelsTheme.Space.sm)
                        .accessibilityIdentifier("updates.cover.retry")
                }
                if let error = store.updateActions.error {
                    Text(error).font(.footnote).foregroundStyle(PanelsTheme.error)
                }
            } else {
                progress
                    .padding(.top, PanelsTheme.Space.lg)
            }
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, PanelsTheme.Space.xl)
    }

    private var progress: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            GeometryReader { geometry in
                let width = geometry.size.width
                let elapsed = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                Capsule().fill(PanelsTheme.faint).frame(width: width * 0.3)
                    .offset(x: width * (reduceMotion ? 0.0 : elapsed * 1.3 - 0.3))
            }
        }
        .frame(width: 180, height: 4)
        .background(PanelsTheme.progressTrack, in: Capsule())
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }
}

extension AppStore {
    func runUpdate(_ action: PanelsUpdateAction, status: PanelsUpdateStatus) {
        let api = client
        let resource = updateResource
        guard !updateActions.busy(status) else { return }
        Haptics.play(.press); Haptics.prepare(.success)
        let shown = updateActions.error
        Task {
            guard api.baseURL == baseURL else { return }
            await updateActions.perform(action, status: status, api: api) { await resource.refresh() }
            // Success means the server accepted the request; the update itself reports on this page.
            if updateActions.error == nil { Haptics.play(.success) } else { Haptics.playError(shown: shown, now: updateActions.error) }
        }
    }
}
