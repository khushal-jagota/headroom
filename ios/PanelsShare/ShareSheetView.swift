import SwiftUI

/// The app's web colors (PanelsTheme.Web), which the extension does not build.
private enum Palette {
    static let surface = Color(hex: 0x121212)
    static let surface2 = Color(hex: 0x1a1a1a)
    static let tile = Color(hex: 0x222222)
    static let iconFill = Color(hex: 0x262626)
    static let composer = Color(hex: 0x2a2a2a)
    static let strong = Color(hex: 0xececec)
    static let text = Color(hex: 0xdadada)
    static let secondary = Color(hex: 0xa7a7a7)
    static let tertiary = Color(hex: 0x8c8c8c)
    static let accent = Color(hex: 0x9aadd2)
    static let ink = Color(hex: 0x111318)
    static let border = Color.white.opacity(0.08)
    static let error = Color(hex: 0xc97c77)
    static let errorSurface = Color(hex: 0x382226)
    static let errorText = Color(hex: 0xf0c9c6)
    static let ringTrack = Color(hex: 0x4a4a4a)
    static let ringHead = Color(hex: 0xd9d9d9)
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }
}

struct ShareSheetView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: ShareModel
    let speech: ConversationSpeech
    let cancel: () -> Void
    @FocusState private var noteFocused: Bool
    @State private var noteID = UUID()

    var body: some View {
        NavigationStack {
            Group {
                if model.client == nil { notSetUp } else { sheet }
            }
            .background(Palette.surface.ignoresSafeArea())
            .navigationTitle("Panels")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { closeButton } }
        }
        .tint(Palette.accent)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private var closeButton: some View {
        if #available(iOS 26, *) {
            Button(role: .close, action: close)
        } else {
            Button(action: close) { Image(systemName: "xmark") }.accessibilityLabel("Close")
        }
    }

    private func close() {
        speech.cancel()
        cancel()
    }

    private var notSetUp: some View {
        VStack(spacing: 0) {
            Image(systemName: "iphone").font(.system(size: 40)).foregroundStyle(Palette.tertiary)
            Text("Open Panels first").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.strong)
                .padding(.top, 12).padding(.bottom, 6)
            Text("Connect the app to your home once, then share again.").font(.system(size: 15))
                .foregroundStyle(Palette.secondary).multilineTextAlignment(.center)
        }
        .padding(.horizontal, 40).padding(.bottom, 80)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var sheet: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if !model.items.isEmpty { shared.padding(.bottom, 20) }
                Text("Send to").font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                    .padding(.horizontal, 4).padding(.bottom, 6)
                destinations
                if let note = model.managersNote {
                    Text(note).font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                        .padding(.horizontal, 4).padding(.top, 8)
                }
            }
            .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { dock }
        .onAppear { speech.shown(by: noteID) }
        .onDisappear { speech.hidden(by: noteID) }
    }

    // MARK: Shared items

    private var shared: some View {
        let media = model.items.filter(\.isMedia)
        return VStack(alignment: .leading, spacing: 8) {
            if media.count == 1 { single(media[0]) }
            else if media.count > 1 {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
                    ForEach(media) { tile($0) }
                }
            }
            ForEach(media.filter { $0.error != nil }) { item in
                Text(left(item)).font(.system(size: 13)).foregroundStyle(Palette.error).padding(.horizontal, 2)
            }
            ForEach(model.items.filter { !$0.isMedia }) { card($0) }
        }
    }

    private func left(_ item: ShareItem) -> String {
        let thing = item.kind == .video ? "This video" : "This photo"
        return thing + (item.tooLarge ? " is too large to include." : " could not be included.") + " The rest will send."
    }

    private func single(_ item: ShareItem) -> some View {
        Group {
            if let preview = item.preview {
                Image(decorative: preview, scale: 1).resizable().scaledToFit()
                    .overlay(alignment: .bottomLeading) { badge(item) }
                    .overlay { state(item, icon: 22) }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .frame(maxWidth: .infinity, maxHeight: 176, alignment: .leading)
            } else {
                Palette.tile.frame(width: 132, height: 176)
                    .overlay { state(item, icon: 22) }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }
        }
        .accessibilityElement()
        .accessibilityLabel(item.kind == .video ? "Video" : "Photo")
    }

    private func tile(_ item: ShareItem) -> some View {
        Palette.tile.aspectRatio(1, contentMode: .fit)
            .overlay { if let preview = item.preview { Image(decorative: preview, scale: 1).resizable().scaledToFill() } }
            .overlay(alignment: .bottomLeading) { badge(item) }
            .overlay { state(item, icon: 22) }
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .accessibilityElement()
            .accessibilityLabel(item.kind == .video ? "Video" : "Photo")
    }

    @ViewBuilder private func badge(_ item: ShareItem) -> some View {
        if item.kind == .video, let duration = item.duration {
            HStack(spacing: 4) {
                Image(systemName: "play.fill").font(.system(size: 9))
                Text(Self.length(duration))
            }
            .font(.system(size: 12, weight: .semibold)).monospacedDigit().foregroundStyle(.white)
            .shadow(color: .black.opacity(0.6), radius: 3, y: 1)
            .padding(6)
        }
    }

    @ViewBuilder private func state(_ item: ShareItem, icon: CGFloat) -> some View {
        if item.preparing {
            Color.black.opacity(0.45).overlay { ShareRing(track: Palette.ringTrack, head: Palette.ringHead) }
        } else if item.error != nil {
            Color.black.opacity(0.55).overlay {
                Image(systemName: "exclamationmark.triangle").font(.system(size: icon)).foregroundStyle(Palette.errorText)
            }
        }
    }

    private static func length(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded())
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }

    @ViewBuilder private func card(_ item: ShareItem) -> some View {
        switch item.kind {
        case .text where item.error == nil:
            Text(item.text ?? "").font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 12)
                .background(Palette.surface2, in: RoundedRectangle(cornerRadius: 12))
        case .link where item.error == nil:
            let host = Self.host(item.text)
            row(title: item.title ?? host, detail: item.title == nil ? nil : host, failed: false) {
                if let icon = item.icon { Image(decorative: icon, scale: 1).resizable().scaledToFit().frame(width: 28, height: 28) }
                else { Text(host.prefix(1).uppercased()).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.tertiary) }
            }
        default:
            let failure = item.error == nil ? nil : item.tooLarge ? "Too large to include" : "Could not be included"
            row(title: item.name.isEmpty ? "File" : item.name, detail: failure ?? item.detail, failed: failure != nil) {
                Image(systemName: "doc").font(.system(size: 20)).foregroundStyle(Palette.tertiary)
            }
        }
    }

    private func row(title: String, detail: String?, failed: Bool, @ViewBuilder icon: () -> some View) -> some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 8).fill(Palette.iconFill).frame(width: 44, height: 44).overlay { icon() }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.strong).lineLimit(1)
                if let detail { Text(detail).font(.system(size: 13)).foregroundStyle(failed ? Palette.error : Palette.tertiary).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .padding(10).frame(minHeight: 64)
        .background(Palette.surface2, in: RoundedRectangle(cornerRadius: 12))
    }

    private static func host(_ link: String?) -> String {
        let host = link.flatMap(URL.init(string:))?.host() ?? link ?? ""
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    // MARK: Destinations

    private var destinations: some View {
        VStack(spacing: 0) {
            destination("Chief", .chief)
            ForEach(model.managers) { manager in
                Palette.border.frame(height: 1)
                destination(manager.title, .manager(manager))
            }
        }
        .background(Palette.surface2, in: RoundedRectangle(cornerRadius: 12))
        .disabled(model.isBusy)
    }

    private func destination(_ title: String, _ value: ShareModel.Destination) -> some View {
        let selected = model.destination == value
        return Button {
            guard !selected else { return }
            model.destination = value
            Haptics.play(.selection)
        } label: {
            HStack {
                Text(title).font(.system(size: 16)).foregroundStyle(Palette.strong).lineLimit(1)
                Spacer()
                Image(systemName: "checkmark").font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Palette.accent).opacity(selected ? 1 : 0)
            }
            .padding(.horizontal, 14).frame(minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Dock

    private var dock: some View {
        VStack(spacing: 10) {
            if case .failed(let reason) = model.phase {
                Text(reason).font(.system(size: 13.5)).foregroundStyle(Palette.errorText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(Palette.errorSurface, in: RoundedRectangle(cornerRadius: 11))
                    .overlay(RoundedRectangle(cornerRadius: 11).stroke(Palette.error.opacity(0.28), lineWidth: 1))
            }
            note
            if let error = speech.error {
                Text(error).font(.system(size: 13)).foregroundStyle(Palette.error)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2)
            }
            sendButton
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 10)
        .background(Palette.surface)
        .overlay(alignment: .top) { Palette.border.frame(height: 1) }
    }

    private var capturing: Bool { speech.recording || speech.starting || speech.transcribing }

    private var note: some View {
        HStack(alignment: .bottom, spacing: 4) {
            if capturing { recording } else {
                TextField("", text: $model.message, prompt: Text("Add a note…").foregroundStyle(Palette.tertiary), axis: .vertical)
                    .lineLimit(1...5).font(.system(size: 15)).foregroundStyle(Palette.strong)
                    .focused($noteFocused)
                    .padding(.vertical, 11)
                Button(action: record) {
                    Image(systemName: "mic").font(.system(size: 19)).foregroundStyle(Palette.secondary)
                        .frame(width: 42, height: 42).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Record a note")
            }
        }
        .padding(.leading, capturing ? 0 : 12).padding(.trailing, 4).padding(.vertical, 1)
        .frame(minHeight: 44)
        .background(Palette.composer, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Palette.accent.opacity(noteFocused ? 0.6 : 0), lineWidth: 1))
        .disabled(model.isBusy)
    }

    private var recording: some View {
        HStack(spacing: 8) {
            Button { speech.cancel(); Haptics.play(.tap) } label: {
                Image(systemName: "xmark").font(.system(size: 17)).foregroundStyle(Palette.secondary)
                    .frame(width: 42, height: 42).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel("Cancel recording")
            HStack(spacing: 3) {
                ForEach(0..<18, id: \.self) { index in
                    Capsule().fill(Palette.secondary)
                        .frame(width: 2, height: 3 + CGFloat(speech.level) * CGFloat(6 + (index * 7 % 15)))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: 24)
            .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: speech.level)
            .accessibilityLabel(speech.recording ? "Recording" : "Turning speech into text")
            if speech.recording, let start = speech.startedAt {
                Text(start, style: .timer).monospacedDigit().font(.system(size: 14)).foregroundStyle(Palette.text)
                    .fixedSize()
            }
            Button { speech.stop(); Haptics.play(.press) } label: {
                Circle().fill(Palette.strong).frame(width: 32, height: 32)
                    .overlay { RoundedRectangle(cornerRadius: 2).fill(Palette.ink).frame(width: 11, height: 11) }
                    .padding(5)
            }
            .buttonStyle(.plain).disabled(!speech.recording).accessibilityLabel("Stop recording")
        }
        .frame(minHeight: 42)
    }

    private func record() {
        speech.error = nil
        noteFocused = false
        Task {
            await speech.start { [model] words in
                model.message = model.message.isEmpty ? words : model.message + " " + words
            }
        }
    }

    private var sendTitle: String {
        switch model.phase {
        case .failed: "Try again"
        case .sending: "Sending"
        case .waiting:
            switch model.preparingKind {
            case .video: "Preparing video"
            case .photo: "Preparing photo"
            default: "Preparing"
            }
        case .ready: "Send to " + model.destinationName
        }
    }

    private var sendButton: some View {
        Button {
            // Words heard so far join the note before it sends.
            if capturing { speech.finish() }
            noteFocused = false
            Task { await model.send() }
        } label: {
            HStack(spacing: 10) {
                if model.isBusy { ShareRing(track: Palette.ink.opacity(0.25), head: Palette.ink) }
                Text(sendTitle).lineLimit(1)
            }
            .font(.system(size: 16.5, weight: .semibold)).foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity).frame(height: 54)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: 12))
            .opacity(model.canSend || model.isBusy ? 1 : 0.5)
        }
        .buttonStyle(PressStyle())
        .disabled(!model.canSend)
        .accessibilityIdentifier("share.send")
    }
}

/// The app's ring: a light head turning on a dark track.
private struct ShareRing: View {
    let track: Color
    let head: Color
    @State private var turning = false

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: 2)
            Circle().trim(from: 0, to: 0.25).stroke(head, style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
        .frame(width: 16, height: 16)
        .rotationEffect(.degrees(turning ? 360 : 0))
        .animation(.linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
        .onAppear { turning = true }
    }
}

private struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}
