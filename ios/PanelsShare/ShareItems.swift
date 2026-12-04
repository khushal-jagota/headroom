import Foundation
import UniformTypeIdentifiers

/// The share sheet's copies of shared files. The system removes the extension's
/// temporary folder; the sheet also clears it when it closes.
enum ShareFiles {
    static let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PanelsShare", isDirectory: true)
    static func clear() { try? FileManager.default.removeItem(at: directory) }
}

/// One shared thing, as the sheet lists it.
struct ShareItem: Identifiable, Sendable {
    enum Kind: Sendable { case link, text, photo, video, file }
    let id = UUID()
    let kind: Kind
    let name: String
    /// A link or text joins the message text. Every other kind becomes one message piece.
    var text: String? = nil
    var piece: ConversationSend.Piece? = nil
    /// Why this item is left out of the message.
    var error: String? = nil
}

/// Item providers are not Sendable, so they stay on the main actor. The heavy work runs
/// off it: photo and video preparation in their own tasks, and file reads in a detached task.
@MainActor enum ShareItems {
    /// The total bytes of file pieces in one share. File pieces travel base64-encoded in the
    /// message body, which the server limits to 20 MiB. Base64 adds a third, and photos can
    /// take 4 MiB of it, so 12 MB of files fits. It also bounds the extension's memory.
    static let combinedFileBytes = 12_000_000

    /// Turns what another app shared into message parts, with the composer's preparation:
    /// photos use the photo budget, videos stay file-backed, and other files become file pieces.
    static func load(_ providers: [NSItemProvider]) async -> [ShareItem] {
        var items: [ShareItem] = []
        var fileBytes = 0
        for provider in providers {
            var item = await load(provider)
            if let data = item.piece?.data, item.kind == .file {
                let bytes = data.utf8.count / 4 * 3
                if fileBytes + bytes > combinedFileBytes {
                    item.piece = nil
                    item.error = "Too large to share with the other files. Share it on its own."
                } else { fileBytes += bytes }
            }
            items.append(item)
        }
        // Several photos share one photo budget, as in the composer.
        let photos = items.indices.filter { items[$0].kind == .photo && items[$0].piece != nil }
        if photos.count > 1 {
            do {
                let prepared = try await ConversationImagePreparation.prepare(photos.map { items[$0].piece! })
                for (index, piece) in zip(photos, prepared) { items[index].piece = piece }
            } catch {
                for index in photos { items[index].piece = nil; items[index].error = error.localizedDescription }
            }
        }
        return items
    }

    private static func load(_ provider: NSItemProvider) async -> ShareItem {
        let name = provider.suggestedName
        if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
            return await loadVideo(provider, name: name)
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            return await loadCopy(provider, type: .image, kind: .photo, name: name ?? "Photo") { url, _ in
                try await ConversationImagePreparation.prepareFile(url)
            }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            do {
                let url = try await object(URL.self, from: provider)
                return ShareItem(kind: .link, name: url.absoluteString, text: url.absoluteString)
            } catch { return ShareItem(kind: .link, name: name ?? "Link", error: error.localizedDescription) }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
           !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            do {
                let text = try await object(String.self, from: provider)
                return ShareItem(kind: .text, name: text, text: text)
            } catch { return ShareItem(kind: .text, name: name ?? "Text", error: error.localizedDescription) }
        }
        // A file provider can also list its file URL; the file's own type names the piece.
        let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) } ?? .data
        return await loadCopy(provider, type: type, kind: .file, name: name ?? "File") { url, type in
            try await Task.detached(priority: .userInitiated) { try FileAttachments.piece(url, type: type) }.value
        }
    }

    private static func loadVideo(_ provider: NSItemProvider, name: String?) async -> ShareItem {
        do {
            let copy = try await copyFile(provider, type: .movie)
            let video = try await VideoAttachments.prepareFile(copy, fileName: copy.lastPathComponent,
                directory: ShareFiles.directory.appendingPathComponent("videos", isDirectory: true),
                progress: { _ in }, export: VideoAttachments.exportVideo)
            try? FileManager.default.removeItem(at: copy)
            if let error = video.preparationError { return ShareItem(kind: .video, name: video.fileName, error: error) }
            let mediaType = UTType(filenameExtension: (video.fileName as NSString).pathExtension)?.preferredMIMEType ?? "video/mp4"
            return ShareItem(kind: .video, name: video.fileName,
                piece: .init(piece: "attachment_upload", mediaType: mediaType, fileName: video.fileName, localVideo: video))
        } catch { return ShareItem(kind: .video, name: name ?? "Video", error: error.localizedDescription) }
    }

    private static func loadCopy(_ provider: NSItemProvider, type: UTType, kind: ShareItem.Kind, name: String,
                                 prepare: @Sendable (URL, UTType) async throws -> ConversationSend.Piece) async -> ShareItem {
        do {
            let copy = try await copyFile(provider, type: type)
            defer { try? FileManager.default.removeItem(at: copy) }
            return ShareItem(kind: kind, name: copy.lastPathComponent, piece: try await prepare(copy, type))
        } catch { return ShareItem(kind: kind, name: name, error: error.localizedDescription) }
    }

    /// The provider's file lives only during its callback, so the copy is made there.
    private static func copyFile(_ provider: NSItemProvider, type: UTType) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, error in
                guard let url else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)); return }
                do {
                    let folder = ShareFiles.directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    let copy = folder.appendingPathComponent(url.lastPathComponent)
                    try FileManager.default.copyItem(at: url, to: copy)
                    continuation.resume(returning: copy)
                } catch { continuation.resume(throwing: error) }
            }
        }
    }

    private static func object<T: _ObjectiveCBridgeable & Sendable>(_ type: T.Type, from provider: NSItemProvider) async throws -> T
    where T._ObjectiveCType: NSItemProviderReading {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: type) { value, error in
                if let value { continuation.resume(returning: value) }
                else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
            }
        }
    }
}
