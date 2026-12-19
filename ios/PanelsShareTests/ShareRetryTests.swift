import XCTest
@testable import Panels

/// The share sheet sends without the app's outbox, so it holds its own retry rule: Try Again
/// after a lost reply sends the exact first message, and new text makes a new message.
/// The extension's model builds on macOS, so this runs in the offline host package.
@MainActor final class ShareRetryTests: XCTestCase {
    override func tearDown() { ShareRequestStub.reset() }

    private func model(finished: @escaping () -> Void) async -> (ShareModel, URLSession) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ShareRequestStub.self]
        let session = URLSession(configuration: configuration)
        let model = ShareModel(client: ShareClient(baseURL: URL(string: "https://share-test.example")!, session: session),
                               saved: UserDefaults(suiteName: "share-retry-\(UUID().uuidString)")!, finish: finished)
        await model.load([])
        return (model, session)
    }

    func testSuggestedManagerMustStillBeActiveAtThisHome() async throws {
        let (plain, session) = await model { }
        defer { session.invalidateAndCancel() }
        let client = try XCTUnwrap(plain.client)
        XCTAssertEqual(plain.destination, .chief)
        let manager = ShareManager(id: "launch", title: "Launch plan", project: "Demo")
        let id = ShareSuggestion.identifier(home: client.baseURL, owner: .manager(manager.id))
        let saved = UserDefaults(suiteName: "share-suggestions-\(UUID().uuidString)")!
        func open(_ suggestion: String) -> ShareModel {
            let sheet = ShareModel(client: client, suggestion: suggestion, saved: saved) { XCTFail("Unexpected send") }
            sheet.message = "A link"
            return sheet
        }
        ShareRequestStub.active = [manager]
        let active = open(id)
        XCTAssertFalse(active.canSend)
        await active.load([])
        XCTAssertEqual(active.destination, .manager(manager))
        XCTAssertTrue(active.canSend)

        let other = open(ShareSuggestion.identifier(home: URL(string: "https://elsewhere.example")!, owner: .manager(manager.id)))
        await other.load([])
        XCTAssertEqual(other.destination, .choose)
        XCTAssertFalse(other.canSend)

        let manual = open(id)
        manual.destination = .chief
        await manual.load([])
        XCTAssertEqual(manual.destination, .chief)

        ShareRequestStub.active = []
        let stale = open(id)
        XCTAssertFalse(stale.canSend)
        await stale.load([])
        XCTAssertEqual(stale.destination, .choose)
        await stale.send()
        XCTAssertTrue(ShareRequestStub.sends.isEmpty)
        stale.destination = .chief
        XCTAssertTrue(stale.canSend)
    }

    private func identity(_ body: Data) throws -> String {
        try XCTUnwrap((JSONSerialization.jsonObject(with: body) as? [String: Any])?["sender_message_id"] as? String)
    }

    func testTryAgainAfterALostReplySendsTheExactMessage() async throws {
        var finished = false
        let (model, session) = await model { finished = true }
        defer { session.invalidateAndCancel(); ShareFiles.clear() }
        // A shared video: once the server records the message, its upload is linked, not ready.
        let folder = ShareFiles.directory.appendingPathComponent("videos", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("clip".utf8).write(to: folder.appendingPathComponent("clip.mp4"))
        let video = SavedVideo(id: "video", fileName: "clip.mp4", filePath: "videos/clip.mp4", byteCount: 4)
        model.items = [ShareItem(kind: .video, name: "clip.mp4",
            piece: .init(piece: "attachment_upload", mediaType: "video/mp4", fileName: "clip.mp4", localVideo: video))]
        model.message = "Look at this"
        // The server records the first send, but its reply is lost.
        ShareRequestStub.loseNextSendReply = true
        await model.send()
        guard case .failed = model.phase else { return XCTFail("A lost reply must show a failure") }
        await model.send()
        XCTAssertTrue(finished)
        XCTAssertEqual(ShareRequestStub.sends.count, 2)
        XCTAssertEqual(ShareRequestStub.sends[0], ShareRequestStub.sends[1], "Try Again must send the same body")
        XCTAssertEqual(ShareRequestStub.reservations, 1, "Try Again must not upload the video again")
    }

    func testNewTextAfterAFailureIsANewMessage() async throws {
        var finished = false
        let (model, session) = await model { finished = true }
        defer { session.invalidateAndCancel() }
        model.message = "Look at this"
        ShareRequestStub.loseNextSendReply = true
        await model.send()
        model.message = "Look at this instead"
        await model.send()
        XCTAssertTrue(finished)
        XCTAssertEqual(ShareRequestStub.sends.count, 2)
        XCTAssertNotEqual(try identity(ShareRequestStub.sends[0]), try identity(ShareRequestStub.sends[1]))
    }
}

private final class ShareRequestStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var sends: [Data] = []
    nonisolated(unsafe) static var loseNextSendReply = false
    nonisolated(unsafe) static var reservations = 0
    nonisolated(unsafe) static var active: [ShareManager] = []
    static func reset() { active = []; sends = []; loseNextSendReply = false; reservations = 0 }

    private static func upload(_ id: String, state: String) -> Data {
        Data("""
        {"upload_id":"\(id)","destination":{"kind":"chief","id":"chief","expected_conversation_id":null},"filename":"clip.mp4",
         "byte_count":4,"received_bytes":4,"state":"\(state)","media_type":"video/mp4","expires_at":4102444800,"error":null}
        """.utf8)
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "share-test.example" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url?.path ?? ""
        let body: Data
        if path == "/api/chief/conversation/send" {
            Self.sends.append(Self.body(of: request))
            if Self.loseNextSendReply {
                Self.loseNextSendReply = false
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                return
            }
            body = Data(#"{"conversation_id":"conv_share","fate":"accepted"}"#.utf8)
        } else if path == "/api/conversation/video-uploads" {
            Self.reservations += 1
            body = Self.upload("upload_\(Self.reservations)", state: "reserved")
        } else if path.hasSuffix("/bytes") {
            body = Self.upload(path.split(separator: "/")[3].description, state: "ready")
        } else if path.hasPrefix("/api/conversation/video-uploads/") {
            // The server linked the upload to the message it recorded.
            body = Self.upload(path.split(separator: "/")[3].description, state: "linked")
        } else {
            body = try! JSONEncoder().encode(["managers": Self.active])
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
        return data
    }
}
