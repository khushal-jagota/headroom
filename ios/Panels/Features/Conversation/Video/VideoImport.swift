import Foundation

extension SavedVideo {
    var fileURL: URL { fileURL(in: LocalStore.directory) }
}

extension VideoAttachments {
    /// Complete the copy while the picker still owns its source URL.
    static func importFile(_ url: URL, fileName: String,
                           progress: @escaping @Sendable (Double) -> Void) async throws -> SavedVideo {
        await LocalStore.shared.waitForVideoStartupSweep()
        return try await prepareFile(url, fileName: fileName,
                              directory: LocalStore.directory.appendingPathComponent("videos", isDirectory: true),
                              progress: progress, export: exportVideo)
    }
}
