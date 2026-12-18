import SwiftUI
import UIKit

struct ScreenPlaceholder: View {
    let title: String
    let symbol: String
    var body: some View {
        ContentUnavailableView(title, systemImage: symbol, description: Text("This screen is being prepared."))
            .panelsScreen().navigationTitle(title)
    }
}

/// A section-level read note. A read that could not reach the server passes no message.
struct LoadErrorView: View {
    let message: String
    let retry: () async -> Void
    var body: some View {
        HStack(alignment: .center, spacing: PanelsTheme.Space.md) {
            Text(message).textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            ScreenRetryButton(retry: retry)
                .accessibilityIdentifier("screen-refresh-error.retry")
        }.padding(.vertical, PanelsTheme.Space.sm)
    }
}

/// A read error that takes the place of one row: the reason cut to `lines`, then Try again.
/// It fits the row it replaces, so the rows below it stay where they were. VoiceOver and Copy
/// carry the whole reason.
struct RowLoadError: View {
    let message: String
    var lines = 1
    let retry: () async -> Void
    var body: some View {
        HStack(spacing: PanelsTheme.Space.md) {
            Text(message).lineLimit(lines).textSelection(.enabled).foregroundStyle(PanelsTheme.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            // Borderless, so a tap on the reason does not retry.
            ScreenRetryButton(retry: retry).buttonStyle(.borderless).fixedSize()
                .accessibilityIdentifier("screen-refresh-error.retry")
        }
    }
}

/// A first read's place: the spinner while it reads, then its error in the same space if it
/// fails. The spinner stays laid out underneath, so nothing below it moves. The spinner and its
/// label are two lines tall, so the reason may use two lines.
struct ReadPlaceholder: View {
    let label: String
    let error: String?
    let retry: () async -> Void
    var body: some View {
        RingSpinner(label, still: error != nil)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(error == nil ? 1 : 0)
            .accessibilityHidden(error != nil)
            .overlay { if let error { RowLoadError(message: error, lines: 2, retry: retry) } }
    }
}

private struct ScreenRetryButton: View {
    let retry: () async -> Void
    @State private var retrying = false
    var body: some View {
        Button {
            retrying = true
            Task { await retry(); retrying = false }
        } label: {
            Text(retrying ? "Retrying…" : "Try again").frame(minHeight: 44)
        }.disabled(retrying)
    }
}

/// Still blocks follow the content layout; quick reads never flash a placeholder.
struct ScreenLoadingView: View {
    let title: String
    @State private var visible = false
    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            RoundedRectangle(cornerRadius: 4).frame(width: 160, height: 26)
            ForEach(0..<(title == "review" ? 2 : 4), id: \.self) { _ in
                VStack(alignment: .leading, spacing: 12) {
                    RoundedRectangle(cornerRadius: 4).frame(height: 18)
                    RoundedRectangle(cornerRadius: 4).frame(maxWidth: 240).frame(height: title == "review" ? 88 : 14)
                }
            }
            Spacer()
        }.foregroundStyle(PanelsTheme.raised).padding(24)
            .opacity(visible ? 1 : 0).allowsHitTesting(false)
            .accessibilityElement(children: .ignore).accessibilityLabel("Loading \(title)")
            .task { do { try await Task.sleep(for: .milliseconds(300)); visible = true } catch {} }
    }
}

private struct ScreenLoadState: ViewModifier {
    let title: String
    let hasContent: Bool
    let error: String?
    let retry: () async -> Void

    /// A failed refresh keeps the content on screen with no note; the next stream event
    /// or pull replaces it. Only a first load the server refused shows its error.
    func body(content: Content) -> some View {
        content
            .overlay {
                if !hasContent {
                    if let error {
                        ContentUnavailableView {
                            Label("Couldn’t load \(title)", systemImage: "exclamationmark.circle")
                        } description: {
                            Text(error).textSelection(.enabled)
                        } actions: {
                            ScreenRetryButton(retry: retry).buttonStyle(.bordered)
                        }
                    } else { ScreenLoadingView(title: title) }
                }
            }
    }
}

extension View {
    func screenLoadState(_ title: String, hasContent: Bool, error: String?, retry: @escaping () async -> Void) -> some View {
        modifier(ScreenLoadState(title: title, hasContent: hasContent, error: error, retry: retry))
    }
}

extension View {
    /// Reloads a screen's detail when its own records change in the navigation view.
    /// The first load stays the screen's own task: a stamp that first appears never
    /// reloads, and a reload never cancels that first load. A record that leaves the
    /// view reloads once, because leaving a window is itself a change to the record,
    /// and reloads again if it returns changed from the last stamp seen.
    func reload(onChangeOf stamp: String?, _ reload: @escaping () async -> Void) -> some View {
        modifier(RecordReload(stamp: stamp, reload: reload))
    }

    /// While on screen, a detail screen names the record it shows and any windows it reads.
    func navigationDemand(_ name: String, selected: ViewOwner? = nil, windows: [ViewWindowRequest] = []) -> some View {
        modifier(NavigationDemand(name: name, selected: selected, windows: windows))
    }
}

private struct RecordReload: ViewModifier {
    let stamp: String?
    let reload: () async -> Void
    @State private var seen: String?
    @State private var present = false
    @State private var reloads = 0

    func body(content: Content) -> some View {
        content
            .onChange(of: stamp, initial: true) { _, stamp in
                guard let stamp else {
                    if present { present = false; reloads += 1 }
                    return
                }
                if let seen, seen != stamp { reloads += 1 }
                seen = stamp; present = true
            }
            .task(id: reloads) { if reloads > 0 { await reload() } }
    }
}

private struct NavigationDemand: ViewModifier {
    @Environment(AppStore.self) private var store
    let name: String
    let selected: ViewOwner?
    let windows: [ViewWindowRequest]

    func body(content: Content) -> some View {
        content
            .onAppear {
                if let selected { store.setNavigationDemand(name, selected: selected, windows: windows) }
                else { store.setNavigationDemand(name, windows) }
            }
            .onDisappear { store.withdrawNavigationDemand(name) }
    }
}

struct ConversationSignalMark: View {
    let signal: ConversationSignal?
    var body: some View {
        Group {
            if signal?.messageForOwner == true {
                Circle().fill(PanelsTheme.accent).frame(width: 8, height: 8).accessibilityLabel("Unread message")
            } else if let activity = signal?.activity, activity.holdsWork {
                RingSpinner(size: .compact, color: PanelsTheme.faint)
                    .accessibilityLabel(activity.busyWords)
            }
        }.frame(width: 14, height: 14, alignment: .trailing)
    }
}

extension ConversationActivity {
    /// The words for an agent that holds work.
    var busyWords: String {
        switch self {
        case .starting: "Starting"
        case .waitingForYou: "Waiting for you"
        default: "Working"
        }
    }
}

extension ConversationSignal {
    /// A row's mark, said as its state: an unread message first, then held work.
    var spokenState: String { messageForOwner ? "Unread message" : working ? activity.busyWords : "" }
}

extension View {
    /// A row is one stop; its visual marks are announced as state, not separate controls.
    func conversationAccessibility(label: String, signal: ConversationSignal?) -> some View {
        accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue(signal?.spokenState ?? "")
    }
}

/// Segments cannot wrap their titles; a menu keeps every choice readable at larger sizes.
private struct AccessibleSegmentedPicker: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize

    @ViewBuilder func body(content: Content) -> some View {
        if typeSize.isAccessibilitySize {
            content.pickerStyle(.menu)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}

extension View {
    func accessibleSegmentedPicker() -> some View { modifier(AccessibleSegmentedPicker()) }
}

struct TicketMachineLabel: View {
    let locale: String?
    var machineId: String? = nil
    var selectable = false
    @Environment(AppStore.self) private var store
    var body: some View {
        let name = TicketMachine.name(locale, machineId: machineId, machines: store.machines)
        Label {
            if selectable {
                PanelsSelectableText(name, font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
            } else { Text(name) }
        } icon: { Image(systemName: TicketMachine.symbol(machineId: machineId, machines: store.machines)) }
            .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            .accessibilityLabel("Runs on \(name)")
    }
}
struct TicketActivityMark: View {
    let locale: String?
    let signal: ConversationSignal?
    var completed = false
    @Environment(AppStore.self) private var store
    var body: some View {
        ConversationSignalMark(signal: TicketMachine.signal(signal, locale: locale, health: store.executorHealth, completed: completed))

    }
}
