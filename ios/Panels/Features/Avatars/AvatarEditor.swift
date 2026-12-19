import SwiftUI

/// The 40-point avatar that leads a Manager's or the Chief's title, with a pencil badge. It
/// opens the avatar editor. Until the avatars are read there is nothing to edit, and its room
/// stays empty.
struct AvatarTitleTrigger: View {
    let owner: AvatarOwner
    let name: String
    @Environment(AppStore.self) private var store
    @State private var editing = false
    private var resource: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }

    var body: some View {
        ZStack {
            if resource.value?.entry(owner) != nil {
                Button { Haptics.play(.selection); editing = true } label: {
                    FeltAvatarView(owner: owner, size: 40, role: .head)
                        .overlay(alignment: .bottomTrailing) {
                            Image(systemName: "pencil").font(.system(size: 9, weight: .semibold))
                                .foregroundStyle(PanelsTheme.Web.strong)
                                .frame(width: 18, height: 18).background(PanelsTheme.Web.selected, in: Circle())
                                .offset(x: 4, y: 2)
                        }
                        .contentShape(Rectangle().inset(by: -4))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Edit \(name) avatar")
                .accessibilityIdentifier("avatar-trigger")
                .sheet(isPresented: $editing) { AvatarEditorSheet(owner: owner, name: name) }
            }
        }
        .frame(width: 40, height: 40)
        .resourceDemand(resource)
    }
}

/// The avatar editor, as a sheet (Felt 2). Every choice is a draft that every avatar on screen
/// shows at once. Cancel or a swipe down restores the saved avatar. Done saves it; a failed save
/// keeps the sheet open with the draft and an error line.
struct AvatarEditorSheet: View {
    let owner: AvatarOwner
    let name: String
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: AvatarLook?
    @State private var action = SheetAction()
    private var resource: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }
    private var entry: AvatarEntry? { resource.value?.entry(owner) }
    private var atDefault: Bool {
        guard let draft, let entry else { return false }
        return draft == AvatarLook(avatar: entry.avatarDefault, colour: entry.colourDefault)
    }
    private static let tile: CGFloat = 44

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                // A save sends the draft it started with, so the choices wait for it.
                VStack(alignment: .leading, spacing: 12) {
                    head
                    if let draft {
                        let avatar = draft.avatar
                        // Above 80 points the full 344-pixel cutout paints, as on the web.
                        FeltImage(look: FeltPainter.Look(draft), size: 200, role: .hero)
                            .frame(maxWidth: .infinity)
                            .accessibilityIdentifier("avatar-editor-hero")
                        swatches(chosen: draft.colour)
                        field("Character", keys: AvatarCatalog.characters, chosen: avatar.character, colour: draft.colour, eyes: false) {
                            Avatar(character: $0, eyes: avatar.eyes)
                        }
                        field("Eyes", keys: AvatarCatalog.eyes, chosen: avatar.eyes, colour: draft.colour, eyes: true) {
                            Avatar(character: avatar.character, eyes: $0)
                        }
                    }
                }
                .disabled(action.busy)
                .padding(16)
            }
            // The error stays in view above the buttons, however far the choices scroll.
            if let error = action.error {
                Text(error).textSelection(.enabled).font(.system(size: PanelsTheme.Web.smallSize))
                    .foregroundStyle(PanelsTheme.Web.errorText)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(PanelsTheme.Web.errorSurface, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
                    .accessibilityIdentifier("avatar-editor-error")
                    .padding(.horizontal, 16).padding(.top, 8)
            }
            HStack(spacing: 8) {
                Button { cancel() } label: { Text("Cancel").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(.bordered).tint(PanelsTheme.Web.text)
                Button { done() } label: {
                    Group { if action.busy { ProgressView() } else { Text("Done") } }.frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent).tint(PanelsTheme.Web.strong).foregroundStyle(PanelsTheme.Web.surface)
                .accessibilityIdentifier("avatar-editor-done")
            }
            .font(.system(size: PanelsTheme.Web.bodySize, weight: .semibold))
            .disabled(action.busy)
            .padding(.horizontal, 16).padding(.bottom, 12).padding(.top, 4)
        }
        .background(PanelsTheme.Web.raised)
        .presentationDragIndicator(.visible)
        .presentationBackground(PanelsTheme.Web.raised)
        .interactiveDismissDisabled(action.busy)
        .resourceDemand(resource)
        // The editor starts from what the screen shows; later reads do not move the draft.
        .onAppear { if draft == nil { draft = AvatarDrafts.shared.shown(owner, in: resource.value) } }
        // Leaving the editor any way but a save is a cancel.
        .onDisappear { AvatarDrafts.shared.clear(owner) }
    }

    private var head: some View {
        HStack(spacing: 8) {
            Text(name).font(.system(size: 20, weight: .semibold)).tracking(-0.4).foregroundStyle(PanelsTheme.Web.strong)
                .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            tool("shuffle", label: "Shuffle avatar", disabled: false) { shuffle() }
            tool("arrow.counterclockwise", label: "Reset avatar", disabled: atDefault) {
                if let entry { change(AvatarLook(avatar: entry.avatarDefault, colour: entry.colourDefault)) }
            }
        }
    }

    private func tool(_ symbol: String, label: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).frame(width: 44, height: 44)
        }
        .foregroundStyle(disabled ? PanelsTheme.Web.faint : PanelsTheme.Web.secondary)
        .disabled(disabled).accessibilityLabel(label)
    }

    /// The colours this owner can take, seven to a row, with a tick on the chosen one.
    private func swatches(chosen: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Colour").foregroundStyle(PanelsTheme.Web.secondary)
                Spacer()
                Text(AvatarCatalog.colourLabel(chosen)).foregroundStyle(PanelsTheme.Web.text)
            }
            .font(.system(size: PanelsTheme.Web.smallSize, weight: .medium))
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
                ForEach(AvatarCatalog.colours(for: owner), id: \.self) { colour in
                    let selected = colour == chosen
                    let steps = PanelsTheme.PageKit.avatarColours[AvatarCatalog.colours.firstIndex(of: colour) ?? 0]
                    Button { if let draft { change(AvatarLook(avatar: draft.avatar, colour: colour)) } } label: {
                        Circle().fill(steps.fill).frame(width: 24, height: 24)
                            .overlay { if selected { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.white) } }
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(AvatarCatalog.colourLabel(colour))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }

    /// One choice's grid: every tile is this owner with that one choice changed, in its colour.
    private func field(_ label: String, keys: [String], chosen: String, colour: String, eyes: Bool,
                       look: @escaping (String) -> Avatar) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label).foregroundStyle(PanelsTheme.Web.secondary)
                Spacer()
                Text(AvatarCatalog.label(chosen)).foregroundStyle(PanelsTheme.Web.text)
            }
            .font(.system(size: PanelsTheme.Web.smallSize, weight: .medium))
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 6), spacing: 4) {
                ForEach(keys, id: \.self) { key in
                    let selected = key == chosen
                    Button { if let draft { change(AvatarLook(avatar: look(key), colour: draft.colour)) } } label: {
                        FeltImage(look: FeltPainter.Look(look(key), colour: colour), size: Self.tile, role: eyes ? .eyes : .choice)
                            .frame(maxWidth: .infinity, minHeight: eyes ? 40 : 48)
                            .background(selected ? PanelsTheme.Web.selected : .clear, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
                            .overlay { if selected { RoundedRectangle(cornerRadius: PanelsTheme.Radius.md).strokeBorder(PanelsTheme.Web.border) } }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(AvatarCatalog.label(key))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }

    private func change(_ next: AvatarLook) {
        guard draft != next else { return }
        Haptics.play(.selection)
        draft = next
        AvatarDrafts.shared.set(owner, next)
    }
    private func shuffle() {
        guard let draft, let response = resource.value,
              let next = AvatarCatalog.shuffled(for: owner, from: draft.avatar, colour: draft.colour, in: response) else { return }
        change(AvatarLook(avatar: next, colour: draft.colour))
    }
    private func cancel() {
        AvatarDrafts.shared.clear(owner)
        dismiss()
    }
    private func done() {
        guard let draft, let entry else { return }
        if draft == entry.look { cancel(); return }
        let (client, resource, owner) = (store.client, resource, owner)
        action.start({
            try await client.saveAvatar(owner, draft, entry: entry)
            // The draft stays on screen until the read shows the saved avatar, so nothing flashes back.
            await resource.refresh()
        }, onSuccess: { dismiss() })
    }
}
