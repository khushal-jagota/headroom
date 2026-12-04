import Foundation

/// Native device endpoint, deliberately separate from Web Push subscriptions. Only the
/// explicit build-time enablement in NotificationController permits this request.
struct NativePushAPI: NativePushRegistering {
    let client: APIClient
    func register(_ device: NativePushRegistration) async throws {
        _ = try await write(device, method: "PUT")
    }
    func registerForLiveActivity(_ device: NativePushRegistration) async throws -> Int {
        let data = try await write(device, method: "PUT")
        struct Registration: Decodable { let registration_version: Int }
        return try JSONDecoder().decode(Registration.self, from: data).registration_version
    }
    func unregister(_ device: NativePushRegistration) async throws {
        _ = try await write(device, method: "DELETE")
    }
    /// Tell the server this device's Live Activity tokens. The device must be registered first.
    func reportLiveActivity(_ device: NativePushRegistration, _ tokens: LiveActivityTokens, registrationVersion: Int, revision: Int, observedGeneration: Int) async throws -> LiveActivityReportResponse {
        var request = try client.request(try client.url("/api/notifications/apns/live-activity"))
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body = try JSONEncoder().encode(device)
        var fields = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        let extra = try JSONSerialization.jsonObject(with: JSONEncoder().encode(tokens)) as? [String: Any] ?? [:]
        fields.merge(extra) { _, new in new }
        fields["registration_version"] = registrationVersion
        fields["revision"] = revision
        fields["observed_generation"] = observedGeneration
        request.httpBody = try JSONSerialization.data(withJSONObject: fields)
        request.timeoutInterval = 25
        let (data, response) = try await client.data(for: request)
        try APIClient.validate(response, data: data)
        return try JSONDecoder().decode(LiveActivityReportResponse.self, from: data)
    }

    private func write(_ device: NativePushRegistration, method: String) async throws -> Data {
        var request = try client.request(try client.url("/api/notifications/apns/devices"))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(device)
        request.timeoutInterval = 25
        let (data, response) = try await client.data(for: request)
        try APIClient.validate(response, data: data)
        return data
    }
}
