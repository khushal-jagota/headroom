import CoreTransferable
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Photos owns the received URL only during this import. Keep a private copy for preparation.
private struct PickedVideo: Transferable, Sendable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let source = received.file
            let destination = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString).appendingPathExtension(source.pathExtension)
            try await Task.detached(priority: .userInitiated) {
                try FileManager.default.copyItem(at: source, to: destination)
            }.value
            return PickedVideo(url: destination)
        }
    }
}

/// The menu and system pickers share the draft that owns the trigger.
struct AttachmentMenu<Trigger: View>: View {
    let model: ConversationModel
    var command: (() -> Void)? = nil
    @ViewBuilder let trigger: () -> Trigger

    @Environment(\.screenTextEntry) private var textEntry
    @State private var importFile = false
    @State private var pickPicture = false
    @State private var picture: PhotosPickerItem?
    @State private var camera = false

    var body: some View {
        Menu {
            Button("Photos", systemImage: "photo.on.rectangle") {
                textEntry?.endEditing()
                pickPicture = true
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Camera", systemImage: "camera") {
                    textEntry?.endEditing()
                    camera = true
                }
            }
            Button("Files", systemImage: "folder") {
                textEntry?.endEditing()
                importFile = true
            }
            if let command {
                Divider()
                Button("Command", systemImage: "slash.circle", action: command)
            }
        } label: {
            trigger()
        }
        .menuOrder(.fixed)
        .photosPicker(isPresented: $pickPicture, selection: $picture, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .onChange(of: picture) { _, selected in
            guard let selected else { return }
            picture = nil
            attaching {
                if let type = selected.supportedContentTypes.first(where: { $0.conforms(to: .movie) }) {
                    await model.attachVideo(fileName: "Video." + (type.preferredFilenameExtension ?? "mov"), load: {
                        guard let video = try await selected.loadTransferable(type: PickedVideo.self) else {
                            throw APIError(status: 0, message: "This video could not be read. Try another video.")
                        }
                        return video.url
                    }, release: { try? FileManager.default.removeItem(at: $0) })
                } else {
                    let type = selected.supportedContentTypes.first(where: { $0.conforms(to: .image) }) ?? .jpeg
                    await model.attachPhoto(fileName: "Picture." + (type.preferredFilenameExtension ?? "jpg"), type: type) {
                        try await selected.loadTransferable(type: Data.self)
                    }
                }
            }
        }
        .sheet(isPresented: $camera) {
            ConversationCamera { capture in
                camera = false
                switch capture {
                case .photo(let image):
                    attaching { await model.attachPhoto(fileName: "Photo.jpg") { image.jpegData(compressionQuality: 0.85) } }
                case .video(let url):
                    attaching { await model.attachVideo(fileName: url.lastPathComponent, load: { url },
                                                  release: { try? FileManager.default.removeItem(at: $0) }) }
                case .failure(let message):
                    attaching {
                        await model.attachVideo(fileName: "Video.mov", load: {
                            throw NSError(domain: "VideoAttachment", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
                        })
                    }
                case nil: break
                }
            }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $importFile, allowedContentTypes: [.data]) { result in
            do {
                let url = try result.get()
                attaching {
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    let type = UTType(filenameExtension: url.pathExtension)
                    if type?.conforms(to: .movie) == true || ["mp4", "mov", "webm", "m4v"].contains(url.pathExtension.lowercased()) {
                        await model.attachVideo(fileName: url.lastPathComponent, load: { url })
                    } else {
                        await model.attachFile(url, type: type)
                    }
                }
            } catch { model.error = error.localizedDescription; Haptics.play(.error) }
        }
    }

    /// Attaching plays an error only when the attempt leaves a new reason in the composer's
    /// error line. A video or file that fails to prepare shows on its own tile instead.
    private func attaching(_ work: @escaping @MainActor () async -> Void) {
        let shown = model.error
        Task {
            await work()
            Haptics.playError(shown: shown, now: model.error)
        }
    }
}
