import Foundation
import UniformTypeIdentifiers

/// A file that is not a photo or a video joins a message as one file piece.
enum FileAttachments {
    static let maximumBytes = 20_000_000
    static let tooLarge = "Choose a file smaller than 20 MB."

    /// Reads the size before the contents, so a large file is refused without loading it.
    static func piece(_ url: URL, type: UTType?,
                      fileSize: (URL) throws -> Int? = { try $0.resourceValues(forKeys: [.fileSizeKey]).fileSize },
                      read: (URL) throws -> Data = { try Data(contentsOf: $0) }) throws -> ConversationSend.Piece {
        if let size = try fileSize(url), size > maximumBytes { throw APIError(status: 413, message: tooLarge) }
        let data = try read(url)
        guard data.count <= maximumBytes else { throw APIError(status: 413, message: tooLarge) }
        return ConversationSend.Piece(piece: "file", data: data.base64EncodedString(),
            mediaType: type?.preferredMIMEType ?? "application/octet-stream", fileName: url.lastPathComponent)
    }
}
