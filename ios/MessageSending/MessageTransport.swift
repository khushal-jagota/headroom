import Foundation
import Observation

// The requests that send a message to the server. The app's APIClient and the share
// sheet's client both conform, so a message from either one uses the same code.

struct APIError: LocalizedError, Sendable {
    let status: Int
    let message: String
    var isUpdateRequired: Bool {
        status == 426 && (message == NativeBuildGate.message || message == HomeCompatibility.message)
    }
    var isChangedProposal: Bool {
        status == 400 && message.hasPrefix("the visible proposal changed; read it again before ")
    }
    var errorDescription: String? { isChangedProposal ? "This changed, review again" : message }
}

/// What a message send needs from a connection to the server.
protocol MessageTransport: Sendable {
    var baseURL: URL { get }
    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse)
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse)
}

struct ConversationSendBody: Sendable {
    let data: Data
    let containsImages: Bool

    init(_ message: ConversationSend) throws {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        data = try encoder.encode(message)
        containsImages = message.content.contains { $0.piece == "image" }
    }
}

extension MessageTransport {
    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }

    func url(_ path: String, query: [URLQueryItem] = []) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              ["https", "http"].contains(components.scheme), components.host != nil else {
            throw APIError(status: 0, message: "Enter a valid server URL in Settings.")
        }
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        components.fragment = nil
        guard let url = components.url else { throw URLError(.badURL) }
        return url
    }

    /// Every native transport goes through this factory, including uploads and streams.
    func request(_ target: URL) throws -> URLRequest {
        guard !NativeBuildGate.requiresUpdate(baseURL) else {
            throw APIError(status: 426, message: NativeBuildGate.message)
        }
        var request = URLRequest(url: target)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(NativeBuildGate.build, forHTTPHeaderField: "X-Panels-iOS-Build")
        request.setValue(try NativeClientIdentity.header(), forHTTPHeaderField: "X-Panels-Client")
        return request
    }

    static func validate(_ response: URLResponse, data: Data = Data()) throws {
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 426 {
            let code = (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error.code
            // Streaming transports have no error body until after headers. 426 is reserved
            // for the native gate on this server, including stream admission.
            if code == "ios_update_required" || data.isEmpty {
                if let url = http.url { NativeBuildGate.requireUpdate(url) }
                throw APIError(status: 426, message: NativeBuildGate.message)
            }
        }
        guard (200..<300).contains(http.statusCode) else {
            let message = (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error.message
            throw APIError(status: http.statusCode, message: message ?? "Server returned HTTP \(http.statusCode).")
        }
    }

    func sendConversation(_ owner: ConversationOwner, message: ConversationSend) async throws -> ConversationDelivery {
        let delivery = try await sendConversation(owner, body: ConversationSendBody(message))
#if os(iOS)
        // The foreground app can finish its outbox write while iOS records the interaction.
        if delivery.accepted { Task { await ShareSuggestion.donate(home: baseURL, owner: owner) } }
#endif
        return delivery
    }

    func sendConversation(_ owner: ConversationOwner, body: ConversationSendBody) async throws -> ConversationDelivery {
        var request = try self.request(try url(owner.path + "/send"))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body.data
        let (data, response) = try await self.data(for: request, navigation: false)
        do { try Self.validate(response, data: data) }
        catch let error as APIError where error.status == 422 && body.containsImages {
            // FastAPI admission errors use `detail`; other requests keep ordinary error handling.
            let detail = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["detail"] as? String
            let reason = detail.map { " " + $0 + "." } ?? ""
            throw APIError(status: 422, message: "The server could not accept these photos." + reason + " Your draft is kept. Remove a photo or choose another photo, then try again.")
        }
        return try Self.decoder().decode(ConversationDelivery.self, from: data)
    }

    func reserveVideoUpload(_ video: SavedVideo, destination: VideoUploadDestination) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(VideoUploadReservation(destination: destination, filename: video.fileName, byteCount: video.byteCount))
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }

    func videoUploadStatus(_ id: String) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads/\(id)"))
        request.timeoutInterval = 25
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }

    func cancelVideoUpload(_ id: String) async throws {
        var request = try self.request(try url("/api/conversation/video-uploads/\(id)"))
        request.httpMethod = "DELETE"
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
    }

    /// Sends the video's bytes from its file, so a large video never sits in memory.
    func uploadVideo(_ file: URL, uploadID: String) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads/\(uploadID)/bytes"))
        request.httpMethod = "PUT"
        request.timeoutInterval = 300
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await self.upload(for: request, fromFile: file)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }
}

/// The server's error body. A protocol extension cannot nest types.
private struct ErrorEnvelope: Decodable {
    struct Detail: Decodable { let code: String?; let message: String? }
    let error: Detail
}
private struct VideoUploadReservation: Encodable {
    let destination: VideoUploadDestination
    let filename: String
    let byteCount: Int64
}

/// A server-scoped latch survives relaunch. A new build automatically gets a fresh key.
/// UserDefaults is thread-safe, so API adapters can use this outside the main actor.
enum NativeBuildGate {
    static let message = "Update Panels from TestFlight"
    static let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
    private static func key(_ url: URL) -> String {
        "panels.updateRequired.\(build).\(url.scheme ?? "https")://\(url.host ?? ""):\(url.port ?? (url.scheme == "http" ? 80 : 443))"
    }
    static func requiresUpdate(_ url: URL) -> Bool { UserDefaults.standard.bool(forKey: key(url)) }
    static func requireUpdate(_ url: URL) { UserDefaults.standard.set(true, forKey: key(url)) }
}

/// One compatibility decision per selected home. The app and its socket share it.
@MainActor @Observable final class HomeCompatibility {
    nonisolated static let message = "Update your Panels home"
    private nonisolated static let legacyLevel = 1
    // Every home supports the original level. Raise this only when the app needs a newer contract.
    private nonisolated static let minimumHomeLevel = 1

    private(set) var requiresUpdate = false
    private let minimum: Int
    @ObservationIgnored private var checkedUntil: ContinuousClock.Instant?
    @ObservationIgnored private var probe: Task<Void, Error>?

    nonisolated init(minimum: Int = HomeCompatibility.minimumHomeLevel) {
        self.minimum = minimum
    }

    func require(fresh: Bool = false, read: @escaping @Sendable () async throws -> Data) async throws {
        guard minimum > Self.legacyLevel else { return }
        if let probe {
            try await probe.value
        } else if fresh || (checkedUntil ?? .now) <= .now {
            checkedUntil = nil
            let probe = Task {
                defer { self.probe = nil }
                struct Metadata: Decodable {
                    let iosHomeCompatibilityLevel: Int?
                }
                let data = try await read()
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                let metadata = try decoder.decode(Metadata.self, from: data)
                requiresUpdate = (metadata.iosHomeCompatibilityLevel ?? Self.legacyLevel) < minimum
                checkedUntil = .now + .seconds(5)
            }
            self.probe = probe
            try await probe.value
        }
        try Task.checkCancellation()
        if requiresUpdate { throw APIError(status: 426, message: Self.message) }
    }
}

extension MessageTransport {
    func requireCompatibleHome(_ compatibility: HomeCompatibility, session: URLSession, fresh: Bool = false) async throws {
        try await compatibility.require(fresh: fresh) {
            var request = try self.request(self.url("/api/meta"))
            request.timeoutInterval = 10
            let (data, response) = try await session.data(for: request)
            guard let url = response.url,
                  url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port else {
                throw URLError(.badServerResponse)
            }
            try Self.validate(response, data: data)
            return data
        }
    }
}

/// An installation identifier, independent of notification permission and credentials.
enum NativeClientIdentity {
    private static let deviceID: String = {
        let key = "panels.client.deviceID"
        if let saved = UserDefaults.standard.string(forKey: key) { return saved }
        let created = UUID().uuidString
        UserDefaults.standard.set(created, forKey: key)
        return created
    }()

    private struct Identity: Encodable {
        let kind = "ios"
        let device_id: String
        let version: String
        let build: Int?
    }

    static func header() throws -> String {
        let identity = Identity(device_id: deviceID, version: NativeBuildGate.build, build: Int(NativeBuildGate.build))
        return String(decoding: try JSONEncoder().encode(identity), as: UTF8.self)
    }
}
