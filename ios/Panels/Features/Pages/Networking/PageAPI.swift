import Foundation

extension APIClient {
    func holderPage(_ holder: PageHolder) async throws -> HolderPage { try await get(holder.pagePath) }
    func holderReadings(_ holder: PageHolder) async throws -> PageReadings { try await get(holder.pagePath + "/readings") }
    func saveHolderPage(_ holder: PageHolder, patch: PageJSON) async throws -> HolderPage {
        try await jsonRequest(holder.pagePath, method: "PATCH", body: patch)
    }

    func manualState(_ id: String, date: String? = nil) async throws -> PageManualState {
        try await get("/api/measures/\(id)/manual-state", query: date.map { [.init(name: "date", value: $0)] } ?? [])
    }
    func writeManual(_ id: String, command: PageManualCommand) async throws -> PageManualResult {
        try await jsonRequest("/api/measures/\(id)/manual-writes", method: "POST", body: command)
    }
    func jsonRequest<Body: Encodable, Response: Decodable & Sendable>(_ path: String, method: String, body: Body) async throws -> Response {
        var request = try self.request(try url(path)); request.httpMethod = method; request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(body)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(Response.self, from: data)
    }
}
