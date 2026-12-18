import AVFoundation
import Foundation
import ImageIO
import LinkPresentation
import UniformTypeIdentifiers

/// The share sheet's copies of shared files. The system removes the extension's
/// temporary folder; the sheet also clears it when it closes.
enum ShareFiles {
    static let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PanelsShare", isDirectory: true)
    static func clear() { try? FileManager.default.removeItem(at: directory) }
}

/// One shared thing, as the sheet shows it.
struct ShareItem: Identifiable, Sendable {
    enum Kind: Sendable { case link, text, photo, video, file }
    let id = UUID()
    let kind: Kind
    var name: String
    /// A link or text joins the message text. Every other kind becomes one message piece.
    var text: String? = nil
    var piece: ConversationSend.Piece? = nil
    /// Compressed bytes until the size of the whole batch is known.
    var photo: ConversationImagePreparation.Photo? = nil
    /// Why this item is left out of the message.
    var error: String? = nil
    /// The item is left out because it is too large, which the sheet names.
    var tooLarge = false
    /// True until the item is ready to send. Send waits for it.
    var preparing = false
    /// A photo's or video's picture, small enough for the sheet.
    var preview: CGImage? = nil
    /// A video's length in seconds.
    var duration: Double? = nil
    /// A link's page title and site icon, when they are known.
    var title: String? = nil
    var icon: CGImage? = nil
    /// A file's type and size, for example "PDF · 2.4 MB".
    var detail: String? = nil

    var isMedia: Bool { kind == .photo || kind == .video }
}

/// Item providers are not Sendable, so they stay on the main actor. The heavy work runs
/// off it: photo and video preparation in their own tasks, and file reads in a detached task.
@MainActor enum ShareItems {
    /// The total bytes of file pieces in one share. File pieces travel base64-encoded in the
    /// message body, which the server limits to 20 MiB. Base64 adds a third, and photos can
    /// take 4 MiB of it, so 12 MB of files fits. It also bounds the extension's memory.
    static let combinedFileBytes = 12_000_000
    /// The longest side of a preview, in pixels: one item shows 176 pt tall, and a grid tile
    /// about 90 pt, at 3x. Small grid previews keep fourteen items inside the memory limit.
    nonisolated static func previewPixels(mediaCount: Int) -> Int { mediaCount > 1 ? 270 : 528 }

    /// What was shared, from the providers' declared types alone, so the sheet can draw
    /// every item before any of them loads. A link or text is read here too: it is small.
    static func placeholders(_ providers: [NSItemProvider]) -> [ShareItem] {
        providers.map { provider in
            let kind = kind(of: provider)
            return ShareItem(kind: kind, name: provider.suggestedName ?? "", preparing: true)
        }
    }

    /// Reads and prepares each item with the composer's preparation, and hands each one back
    /// as it changes: photos use the photo budget, videos stay file-backed, and other files
    /// become file pieces. A preview arrives before its item is ready to send.
    static func prepare(_ providers: [NSItemProvider], as placeholders: [ShareItem], titles: [String?] = [],
                        update: @escaping @MainActor (Int, ShareItem) -> Void) async {
        var items = placeholders
        var fileBytes = 0
        let pixels = previewPixels(mediaCount: items.filter(\.isMedia).count)
        func prepareItem(_ index: Int) async {
            var item = await load(providers[index], as: items[index], previewPixels: pixels) { update(index, $0) }
            if item.kind == .link, item.title == nil, index < titles.count { item.title = titles[index] }
            if let data = item.piece?.data, item.kind == .file {
                let bytes = data.utf8.count / 4 * 3
                if fileBytes + bytes > combinedFileBytes {
                    item.piece = nil
                    item.tooLarge = true
                    item.error = "Too large to share with the other files. Share it on its own."
                } else { fileBytes += bytes }
            }
            // Several photos share one photo budget, so each waits for the others.
            if item.photo == nil { item.preparing = false }
            items[index] = item
            update(index, item)
            if item.kind == .link, item.title == nil, let link = item.text.flatMap(URL.init(string:)) {
                let shown = item
                Task {
                    let summary = await linkSummary(link)
                    var titled = shown
                    titled.title = summary.title
                    titled.icon = summary.icon
                    update(index, titled)
                }
            }
        }
        // A large video can take a minute to compress, so videos go last and the other
        // previews do not wait behind it.
        let videos = items.indices.filter { items[$0].kind == .video }
        for index in items.indices where items[index].kind != .video { await prepareItem(index) }
        let photos = items.indices.filter { items[$0].photo != nil }
        if !photos.isEmpty {
            do {
                let prepared = try await ConversationImagePreparation.prepareSharedPhotos(photos.map { items[$0].photo! })
                for (index, piece) in zip(photos, prepared) { items[index].piece = piece }
            } catch {
                for index in photos {
                    items[index].piece = nil
                    items[index].error = error.localizedDescription
                    items[index].tooLarge = (error as? ConversationImagePreparation.Failure) == .cannotFit
                }
            }
        }
        for index in photos {
            items[index].photo = nil
            items[index].preparing = false
            update(index, items[index])
        }
        for index in videos { await prepareItem(index) }
    }

    private static func kind(of provider: NSItemProvider) -> ShareItem.Kind {
        if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) { return .video }
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) { return .photo }
        let fileURL = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), !fileURL { return .link }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), !fileURL { return .text }
        return .file
    }

    private static func load(_ provider: NSItemProvider, as placeholder: ShareItem, previewPixels: Int,
                             shown: @MainActor (ShareItem) -> Void) async -> ShareItem {
        var item = placeholder
        let name = provider.suggestedName
        switch item.kind {
        case .video:
            return await loadVideo(provider, item, previewPixels: previewPixels, shown: shown)
        case .photo:
            return await loadCopy(provider, type: .image, item, fallbackName: name ?? "Photo") { copy in
                var item = item
                item.preview = await Self.picture(copy, pixels: previewPixels)
                shown(item)
                return item
            } prepare: { item, url, _ in
                item.photo = try await ConversationImagePreparation.readSharedPhoto(url)
            }
        case .link:
            do {
                let url = try await object(URL.self, from: provider)
                item.name = url.absoluteString; item.text = url.absoluteString
            } catch { item.error = error.localizedDescription }
            return item
        case .text:
            do {
                let text = try await object(String.self, from: provider)
                item.name = text; item.text = text
            } catch { item.error = error.localizedDescription }
            return item
        case .file:
            // A file provider can also list its file URL; the file's own type names the piece.
            let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) } ?? .data
            return await loadCopy(provider, type: type, item, fallbackName: name ?? "File") { copy in
                var item = item
                item.detail = Self.fileDetail(copy, type: type)
                return item
            } prepare: { item, url, type in
                item.piece = try await Task.detached(priority: .userInitiated) { try FileAttachments.piece(url, type: type) }.value
            }
        }
    }

    private static func loadVideo(_ provider: NSItemProvider, _ placeholder: ShareItem, previewPixels: Int,
                                  shown: @MainActor (ShareItem) -> Void) async -> ShareItem {
        var item = placeholder
        do {
            let copy = try await copyFile(provider, type: .movie)
            (item.preview, item.duration) = await Self.frame(copy, pixels: previewPixels)
            shown(item)
            let video = try await VideoAttachments.prepareFile(copy, fileName: copy.lastPathComponent,
                directory: ShareFiles.directory.appendingPathComponent("videos", isDirectory: true),
                progress: { _ in }, export: VideoAttachments.exportVideo)
            try? FileManager.default.removeItem(at: copy)
            item.name = video.fileName
            // A video fails preparation only when it is over the size limit and cannot be made to fit.
            if let error = video.preparationError { item.error = error; item.tooLarge = true; return item }
            let mediaType = UTType(filenameExtension: (video.fileName as NSString).pathExtension)?.preferredMIMEType ?? "video/mp4"
            item.piece = .init(piece: "attachment_upload", mediaType: mediaType, fileName: video.fileName, localVideo: video)
        } catch { item.error = error.localizedDescription }
        return item
    }

    private static func loadCopy(_ provider: NSItemProvider, type: UTType, _ placeholder: ShareItem, fallbackName: String,
                                 copied: (URL) async -> ShareItem,
                                 prepare: (inout ShareItem, URL, UTType) async throws -> Void) async -> ShareItem {
        var item = placeholder
        do {
            let copy = try await copyFile(provider, type: type)
            defer { try? FileManager.default.removeItem(at: copy) }
            item = await copied(copy)
            item.name = copy.lastPathComponent
            try await prepare(&item, copy, type)
        } catch {
            if item.name.isEmpty { item.name = fallbackName }
            item.error = error.localizedDescription
            item.tooLarge = (error as? APIError)?.status == 413 || (error as? ConversationImagePreparation.Failure) == .cannotFit
        }
        return item
    }

    /// A photo's preview, read at preview size without decoding the whole photo.
    private nonisolated static func picture(_ url: URL, pixels: Int) async -> CGImage? {
        await Task.detached(priority: .userInitiated) {
            autoreleasepool {
                guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
                return CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: pixels] as CFDictionary)
            }
        }.value
    }

    /// A video's first picture and its length.
    private nonisolated static func frame(_ url: URL, pixels: Int) async -> (CGImage?, Double?) {
        let asset = AVURLAsset(url: url)
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: pixels, height: pixels)
        let image = try? await generator.image(at: .zero).image
        let duration = try? await asset.load(.duration).seconds
        return (image, duration)
    }

    private static func fileDetail(_ url: URL, type: UTType) -> String {
        let kind = type.preferredFilenameExtension?.uppercased() ?? url.pathExtension.uppercased()
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 }
        let parts = [kind.isEmpty ? nil : kind, size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }]
        return parts.compactMap { $0 }.joined(separator: " · ")
    }

    /// A link's page title and site icon, with a short time limit. Send never waits for it.
    private static func linkSummary(_ url: URL) async -> (title: String?, icon: CGImage?) {
        let metadata = LPMetadataProvider()
        metadata.timeout = 4
        let (title, data) = await withCheckedContinuation { (continuation: CheckedContinuation<(String?, Data?), Never>) in
            metadata.startFetchingMetadata(for: url) { found, _ in
                let title = found?.title
                guard let icon = found?.iconProvider else { continuation.resume(returning: (title, nil)); return }
                _ = icon.loadDataRepresentation(for: .image) { data, _ in continuation.resume(returning: (title, data)) }
            }
        }
        let icon = data.flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }.flatMap {
            CGImageSourceCreateThumbnailAtIndex($0, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: 132] as CFDictionary)
        }
        return (title, icon)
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
