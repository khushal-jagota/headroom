import SwiftUI

struct ShareSheetView: View {
    @Bindable var model: ShareModel
    let cancel: () -> Void
    /// The app's accent, PanelsTheme.accent.
    private let accent = Color(red: 0x9a / 255, green: 0xad / 255, blue: 0xd2 / 255)

    var body: some View {
        NavigationStack {
            Group {
                if model.client == nil {
                    ContentUnavailableView("Open Panels first", systemImage: "iphone",
                        description: Text("Open the Panels app once and connect to your home. Then share again."))
                } else {
                    form
                }
            }
            .navigationTitle("Panels")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: cancel) }
                if model.client != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        if model.phase == .sending { ProgressView() }
                        else {
                            Button(isFailed ? "Try Again" : "Send") { Task { await model.send() } }
                                .bold().disabled(!model.canSend)
                        }
                    }
                }
            }
        }
        .tint(accent)
        .preferredColorScheme(.dark)
    }

    private var isFailed: Bool { if case .failed = model.phase { true } else { false } }

    private var form: some View {
        Form {
            if case .failed(let reason) = model.phase {
                Section { Label(reason, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
            }
            Section {
                TextField("Add a message", text: $model.message, axis: .vertical)
                    .lineLimit(1...6)
                if model.phase == .preparing {
                    HStack { ProgressView(); Text("Preparing").foregroundStyle(.secondary) }
                }
                ForEach(model.items) { item in row(item) }
            }
            Section {
                destination("Chief", subtitle: nil, .chief)
                ForEach(model.managers) { manager in
                    destination(manager.title, subtitle: manager.project, .manager(manager))
                }
            } header: { Text("Send to") } footer: {
                if let managersError = model.managersError { Text(managersError) }
            }
        }
        .disabled(model.phase == .sending)
    }

    private func row(_ item: ShareItem) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name).lineLimit(2)
                if let error = item.error { Text("Not included: " + error).font(.footnote).foregroundStyle(.red) }
            }
        } icon: {
            Image(systemName: icon(item.kind))
        }
    }

    private func icon(_ kind: ShareItem.Kind) -> String {
        switch kind {
        case .link: "link"
        case .text: "text.alignleft"
        case .photo: "photo"
        case .video: "video"
        case .file: "doc"
        }
    }

    private func destination(_ title: String, subtitle: String?, _ value: ShareModel.Destination) -> some View {
        Button { model.destination = value } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(.primary)
                    if let subtitle, !subtitle.isEmpty { Text(subtitle).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer()
                if model.destination == value { Image(systemName: "checkmark").foregroundStyle(accent) }
            }
        }
        .accessibilityAddTraits(model.destination == value ? .isSelected : [])
    }
}
