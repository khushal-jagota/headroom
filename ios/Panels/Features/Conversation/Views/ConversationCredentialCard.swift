import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A credential request in Chat and Review, as the web card draws it: a pending request asks for the
/// key with Save and Decline, and a settled one is one quiet line with its delivery.
/// Typed values stay in the screen's memory-only drafts (CredentialRequestDrafts).
struct ConversationCredentialCard: View {
    let request: ConversationBody
    let drafts: CredentialRequestDrafts
    let readOnly: Bool
    /// Who asks, where the screen around the card does not say it.
    var requester: String? = nil
    @Environment(AppStore.self) private var store
    @State private var importing = false
    /// The file field being chosen. The picker clears `importing` before its completion runs.
    @State private var importTarget: String?

    var body: some View {
        let draft = drafts.draft(for: request)
        let current = CredentialRequestEntry.current(request, draft: draft)
        Group {
            if current.state != "pending" { settled(current, draft: draft) }
            else if readOnly {
                quietLine("\(current.provider ?? "API") API key · \(current.name ?? "") · Requested")
            } else { pending(current, draft: draft) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("credential-card")
    }

    private func quietLine(_ text: String) -> some View {
        PanelsSelectableText(text, font: .preferredFont(forTextStyle: .subheadline), color: UIColor(PanelsTheme.faint))
    }

    @ViewBuilder private func settled(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            quietLine(CredentialRequestEntry.settledLine(current))
            if let note = CredentialRequestEntry.deliveryNote(current) {
                Text(note.text).font(ConversationTypography.metadata)
                    .foregroundStyle(note.caution ? PanelsTheme.PageKit.attention : PanelsTheme.faint)
            }
            if !readOnly, current.delivery?.status == "refused" {
                Button(draft.busy ? "Sending…" : "Retry delivery") {
                    keyWrite(draft) { await draft.act(.retryDelivery, current, row: request, using: store.client) }
                }
                .buttonStyle(ReviewButtonStyle())
                .disabled(draft.busy)
            }
            if let error = draft.error { errorText(error) }
        }
    }

    @ViewBuilder private func pending(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        @Bindable var draft = draft
        let replacement = CredentialRequestEntry.isReplacement(current)
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                Text(["Needs a key", requester].compactMap { $0 }.joined(separator: " · ")).font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.accent)
                Text(CredentialRequestEntry.title(current)).font(.headline).foregroundStyle(PanelsTheme.strong)
                if let use = current.use, !use.isEmpty {
                    Text(use).font(ConversationTypography.body).foregroundStyle(PanelsTheme.muted)
                }
            }
            field("Key name") {
                if replacement {
                    Text(current.name ?? "").font(.system(.body, design: .monospaced)).foregroundStyle(PanelsTheme.text)
                        .textSelection(.enabled)
                } else {
                    TextField("KEY_NAME", text: $draft.name)
                        .font(.system(.body, design: .monospaced))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(nil)
                        .disabled(draft.busy)
                        .accessibilityLabel("Key name").accessibilityIdentifier("credential-name")
                        .modifier(CredentialWell())
                }
            }
            if !draft.stale {
                if let fields = CredentialRequestEntry.requestedFields(current) {
                    ForEach(fields, id: \.name) { requested in
                        field(requested.name) {
                            if requested.file { fileChooser(requested.name, draft: draft) }
                            else {
                                secureEntry(requested.name, text: Binding(
                                    get: { draft.fields[requested.name] ?? "" },
                                    set: { draft.fields[requested.name] = $0; draft.saveFailed = false }),
                                    identifier: "credential-field-" + requested.name, draft: draft)
                                keyNote(CredentialRequestEntry.pastedKeyNote(draft.fields[requested.name] ?? "", bearer: false))
                            }
                        }
                    }
                } else {
                    field(replacement ? "New API key" : "API key") {
                        secureEntry(replacement ? "Paste the new key" : "Paste the key", text: Binding(
                            get: { draft.secret }, set: { draft.secret = $0; draft.saveFailed = false }),
                            identifier: "credential-secret", draft: draft)
                        keyNote(CredentialRequestEntry.pastedKeyNote(draft.secret, bearer: current.authKind == "bearer"))
                    }
                }
            }
            if replacement {
                Text("Replaces this key everywhere it is used.").font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.faint)
            }
            if current.help?.isEmpty == false || current.helpUrl != nil { help(current, draft: draft) }
            if let error = draft.error { errorText(error) }
            if draft.stale {
                Button("Review current key") { keyWrite(draft) { await draft.act(.review, current, row: request, using: store.client) } }
                    .buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-review")
            }
            if draft.reviewed {
                Text("Current key · updated just now").font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.faint)
            }
            HStack(spacing: PanelsTheme.Space.sm) {
                Button("Decline") { keyWrite(draft) { await draft.act(.reject, current, row: request, using: store.client) } }
                    .buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-decline")
                if !draft.stale {
                    Button(draft.busy ? "Saving…" : draft.saveFailed ? "Retry" : replacement ? "Replace key" : "Save key") {
                        keyWrite(draft) { await draft.submit(current, row: request, using: store.client) }
                    }
                    .buttonStyle(ReviewButtonStyle(primary: true))
                    .disabled(draft.busy || !CredentialRequestEntry.canSave(current, draft: draft))
                    .accessibilityIdentifier("credential-save")
                }
            }
        }
        .padding(PanelsTheme.Space.lg)
        .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.lg))
        .overlay(RoundedRectangle(cornerRadius: PanelsTheme.Radius.lg).stroke(PanelsTheme.border))
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            guard let name = importTarget else { return }
            importTarget = nil
            choose(result, field: name, body: current, draft: draft)
        }
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.faint).accessibilityHidden(true)
            content()
        }
    }

    private func secureEntry(_ prompt: String, text: Binding<String>, identifier: String, draft: CredentialRequestDraft) -> some View {
        // A one-time-code type keeps iOS from offering to save the key to Passwords.
        SecureField(prompt, text: text)
            .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.oneTimeCode)
            .disabled(draft.busy)
            .accessibilityIdentifier(identifier)
            .modifier(CredentialWell())
    }

    @ViewBuilder private func keyNote(_ note: (text: String, removes: Bool)?) -> some View {
        if let note {
            Text(note.text).font(ConversationTypography.metadata)
                .foregroundStyle(note.removes ? PanelsTheme.PageKit.attention : PanelsTheme.faint)
        }
    }

    private func fileChooser(_ name: String, draft: CredentialRequestDraft) -> some View {
        HStack(spacing: PanelsTheme.Space.sm) {
            Button(draft.files[name] == nil ? "Choose file" : "Choose another file") { importTarget = name; importing = true }
                .disabled(draft.busy).frame(minHeight: 44)
                .accessibilityLabel("Choose a file for \(name)")
                .accessibilityIdentifier("credential-file-" + name)
            Text(draft.files[name] ?? "No file chosen").font(.system(.footnote, design: .monospaced))
                .foregroundStyle(PanelsTheme.faint).lineLimit(1).truncationMode(.middle)
        }
    }

    /// A file field keeps only the file's text, in memory, and only while the request waits.
    private func choose(_ result: Result<URL, Error>, field name: String, body current: ConversationBody, draft: CredentialRequestDraft) {
        guard case .success(let url) = result else { return }
        do {
            let text = try CredentialRequestEntry.readKeyFile(url)
            guard !draft.busy, current.state == "pending" else { return }
            draft.fields[name] = text
            draft.files[name] = url.lastPathComponent
            draft.error = nil
        } catch {
            draft.error = (error as? CredentialRequestFailure)?.message ?? "That file could not be read."
            Haptics.play(.error)
        }
    }

    /// A key write plays `press`, then its outcome: `warning` when this write found the key
    /// changed under it, `error` beside a new reason, or `success`.
    private func keyWrite(_ draft: CredentialRequestDraft, _ work: @escaping @MainActor () async -> Void) {
        Haptics.play(.press); Haptics.prepare(.success)
        let wasStale = draft.stale, shown = draft.error
        Task {
            await work()
            if draft.stale && !wasStale { Haptics.play(.warning) }
            else if draft.error == nil { Haptics.play(.success) }
            else { Haptics.playError(shown: shown, now: draft.error) }
        }
    }

    @ViewBuilder private func help(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            Button {
                draft.helpOpen.toggle()
            } label: {
                HStack(spacing: 4) {
                    Text("How to get a key").underline()
                    Image(systemName: draft.helpOpen ? "chevron.down" : "chevron.right").font(.caption)
                }
            }
            .buttonStyle(.plain).foregroundStyle(PanelsTheme.text).frame(minHeight: 44)
            .accessibilityValue(draft.helpOpen ? "Expanded" : "Collapsed")
            if draft.helpOpen {
                if let help = current.help, !help.isEmpty {
                    Text(help).font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.faint)
                }
                if let link = current.helpUrl.flatMap(URL.init(string:)), link.scheme == "https" {
                    Link("\(current.provider ?? "Provider") guide", destination: link).font(ConversationTypography.metadata)
                }
            }
        }
    }

    private func errorText(_ text: String) -> some View {
        Text(text).font(ConversationTypography.metadata).foregroundStyle(PanelsTheme.error)
            .accessibilityIdentifier("credential-error")
    }
}

/// The input well inside the raised card: recessed fill, a hairline, 44 points tall.
private struct CredentialWell: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, PanelsTheme.Space.md)
            .frame(minHeight: 44)
            .background(PanelsTheme.recessed, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
            .overlay(RoundedRectangle(cornerRadius: PanelsTheme.Radius.md).stroke(PanelsTheme.border))
    }
}
