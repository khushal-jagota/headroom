import Foundation

/// The share sheet's connection to the home. It sends with the app's message requests.
struct ShareClient: MessageTransport {
    let baseURL: URL
    var session: URLSession = .shared
    var homeCompatibility = HomeCompatibility()

    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: request.httpMethod != "GET")
        return try await session.data(for: request)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        return try await session.upload(for: request, fromFile: file)
    }

    /// The Managers that are not settled, as the app's Sidebar lists them.
    func activeManagers() async throws -> [ShareManager] {
        struct Page: Decodable { let managers: [ShareManager] }
        var request = try self.request(try url("/api/managers", query: [.init(name: "detail", value: "summary"),
            .init(name: "settled", value: "false"), .init(name: "limit", value: "100")]))
        request.timeoutInterval = 25
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(Page.self, from: data).managers
    }

    /// Uploads each video from its file and names it by its upload, as the app's outbox does.
    /// `uploads` keeps finished uploads, so Try Again sends the same message.
    func resolveVideos(_ pieces: [ConversationSend.Piece], destination: VideoUploadDestination,
                       uploads: inout [String: String]) async throws -> [ConversationSend.Piece] {
        var resolved: [ConversationSend.Piece] = []
        for piece in pieces {
            guard let video = piece.localVideo else { resolved.append(piece); continue }
            if let uploadID = uploads[video.id], (try? await videoUploadStatus(uploadID))?.state == "ready" {
                resolved.append(.init(piece: "attachment_upload", uploadId: uploadID))
                continue
            }
            let reserved = try await reserveVideoUpload(video, destination: destination)
            let status = try await uploadVideo(video.fileURL(in: ShareFiles.directory), uploadID: reserved.uploadId)
            guard status.state == "ready" else {
                throw APIError(status: 0, message: status.error ?? "The video upload did not finish. Try again.")
            }
            uploads[video.id] = status.uploadId
            resolved.append(.init(piece: "attachment_upload", uploadId: status.uploadId))
        }
        return resolved
    }
}

struct ShareManager: Decodable, Hashable, Identifiable, Sendable {
    let id: String
    let title: String
    let project: String
}
