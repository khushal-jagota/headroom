import SwiftUI

/// One owner's Felt 2 avatar at one size, still. It shows the editor's draft while one is open.
/// Every owner has an avatar, so it holds its room before the avatars are read and the name does not move.
struct FeltAvatarView: View {
    let owner: AvatarOwner
    let size: CGFloat
    let role: FeltPainter.Role
    /// In the sidebar, the step its felt shadows take.
    var markStep: FeltPainter.MarkStep? = nil
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }

    var body: some View {
        // A ZStack exists even while empty, so its read starts before the avatar shows.
        ZStack {
            if let shown = AvatarDrafts.shared.shown(owner, in: resource.value) {
                FeltImage(look: FeltPainter.Look(shown, markStep: markStep), size: size, role: role)
            }
        }
        .frame(width: size, height: size)
        .resourceDemand(resource)
    }
}

/// One look painted at one size. A look painted before shows at once; a new one paints off
/// the main thread, and the last painting stays until it is ready.
struct FeltImage: View {
    let look: FeltPainter.Look
    let size: CGFloat
    let role: FeltPainter.Role
    @Environment(\.displayScale) private var scale
    @State private var painted: CGImage?

    var body: some View {
        let image = FeltPainter.shared.cached(look, points: size, scale: scale, role: role)
            ?? painted
        Group {
            if let image {
                Image(decorative: image, scale: CGFloat(image.width) / size).interpolation(.high)
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: "\(look.key).\(size).\(scale)") {
            guard FeltPainter.shared.cached(look, points: size, scale: scale, role: role) == nil else { return }
            let (look, size, scale, role) = (look, size, scale, role)
            let image = await Task.detached(priority: .userInitiated) {
                try? FeltPainter.shared.image(look, points: size, scale: scale, role: role)
            }.value
            if let image, !Task.isCancelled { painted = image }
        }
    }
}
