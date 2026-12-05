import Foundation
import Observation

enum UpdateResources {
    static let status = ResourceRegistration<PanelsUpdateStatus>(key: "/api/updates", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

enum PanelsUpdateAction: Sendable {
    case install
    case retryServer
    case retryMachine(PanelsUpdateStatus.Machine)
    case retryMachines
}

extension APIClient {
    @discardableResult
    func performUpdate(_ action: PanelsUpdateAction, status: PanelsUpdateStatus) async throws -> PanelsUpdateStatus.Attempt? {
        let path: String
        var body: Data?
        let pathCharacters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let segment: (String) -> String = { $0.addingPercentEncoding(withAllowedCharacters: pathCharacters) ?? $0 }
        switch action {
        case .install:
            guard status.allowedActions.contains("update"), let offer = status.available else {
                throw APIError(status: 409, message: "This update is no longer available.")
            }
            path = "/api/updates/install"
            body = try JSONSerialization.data(withJSONObject: ["app_sha": offer.appSha])
        case .retryServer:
            guard status.allowedActions.contains("retry"), let attempt = status.attempt else {
                throw APIError(status: 409, message: "This update changed. Read the status and try again.")
            }
            path = "/api/updates/attempts/\(segment(attempt.attemptId))/retry"
        case .retryMachine(let machine):
            guard machine.canRetry, let attempt = machine.attemptId else {
                throw APIError(status: 409, message: "This machine update is no longer available to retry.")
            }
            path = "/api/updates/attempts/\(segment(attempt))/machines/\(segment(machine.machineId))/retry"
        case .retryMachines:
            var firstError: Error?
            for machine in status.failedMachines where machine.canRetry {
                try Task.checkCancellation()
                do { try await performUpdate(.retryMachine(machine), status: status) }
                catch { if firstError == nil { firstError = error } }
            }
            if let firstError { throw firstError }
            return nil
        }
        var target = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        target.percentEncodedPath = path
        target.query = nil
        target.fragment = nil
        guard let targetURL = target.url else { throw URLError(.badURL) }
        var request = try self.request(targetURL)
        request.httpMethod = "POST"
        request.timeoutInterval = 25
        request.setValue(status.appSha, forHTTPHeaderField: "X-Panels-App-SHA")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response) = try await self.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let detail = object["detail"] as? String {
            throw APIError(status: http.statusCode, message: detail)
        }
        try Self.validate(response, data: data)
        return (try? Self.decoder().decode(UpdateActionAnswer.self, from: data))?.attempt
    }
}

private struct UpdateActionAnswer: Decodable { let attempt: PanelsUpdateStatus.Attempt? }

/// Update actions never enter the message outbox and never repeat themselves.
@MainActor @Observable final class UpdateActionsState {
    private(set) var inFlight = false
    private(set) var error: String?
    private var generation = UUID()
    private var startingKey: String?
    private var startingUntil = Date.distantPast
    private var accepted: PanelsUpdateStatus.Attempt?
    private var observedAttempt: String?
    private var continuedAttempt: String?

    func reset() {
        generation = UUID()
        inFlight = false
        error = nil
        startingKey = nil
        startingUntil = .distantPast
        accepted = nil
        observedAttempt = nil
        continuedAttempt = nil
    }
    func starting(_ status: PanelsUpdateStatus?, now: Date = .now) -> Bool {
        guard let status else { return false }
        return startingKey == status.answerKey && (accepted != nil || now < startingUntil)
    }
    func busy(_ status: PanelsUpdateStatus?, now: Date = .now) -> Bool { inFlight || starting(status, now: now) }

    func observe(_ status: PanelsUpdateStatus?) {
        guard let status else { return }
        if status.state == "updating" { observedAttempt = status.attempt?.attemptId }
        if startingKey != status.answerKey { startingKey = nil; accepted = nil }
    }

    func proceed(_ status: PanelsUpdateStatus?) {
        continuedAttempt = status?.attempt?.attemptId
        error = nil
    }

    func cover(_ status: PanelsUpdateStatus?, connected: Bool, now: Date = .now) -> PanelsUpdateCover? {
        guard let status, status.writePauseReason != "move" else { return nil }
        let copy = status.copy
        let starting = starting(status, now: now) || (!connected && startingKey == status.answerKey)
        if let attempt = status.attempt, attempt.state == "failed", !starting,
           (status.state == "failed" || observedAttempt == attempt.attemptId),
           continuedAttempt != attempt.attemptId {
            let failure = status.card?.experience?.failure
            let canContinue = status.writesAdmitted != false
            return .init(phase: .failed, title: copy.failed.title,
                         lead: failure?.previousVersionAvailable == true ? copy.failed.restored : "",
                         detail: failure?.detail ?? attempt.detail ?? status.card?.detail,
                         retry: canContinue && status.canRetryServer ? copy.failed.retry : nil,
                         proceed: canContinue ? copy.failed.continue : nil)
        }
        let recovering = !connected && status.attempt?.state == "done" &&
            observedAttempt != nil && observedAttempt == status.attempt?.attemptId
        let stillPaused = status.writesAdmitted == false && status.attempt?.state != "failed"
        guard starting || status.state == "updating" || stillPaused || recovering else { return nil }
        if !connected && PanelsUpdateStatus.passedDeadline(status.deadlineAt ?? accepted?.deadlineAt, now: now) {
            return .init(phase: .late, title: copy.late.title, lead: copy.late.lead)
        }
        return .init(phase: .updating, title: copy.updating.title, lead: copy.updating.lead)
    }

    func perform(_ action: PanelsUpdateAction, status: PanelsUpdateStatus, api: APIClient, refresh: @MainActor () async -> Void) async {
        guard !busy(status) else { return }
        let operation = generation
        inFlight = true
        error = nil
        switch action {
        case .install, .retryServer:
            startingKey = status.answerKey
            startingUntil = .now.addingTimeInterval(30)
            accepted = nil
        case .retryMachine, .retryMachines: break
        }
        do {
            let answer = try await api.performUpdate(action, status: status)
            guard generation == operation else { return }
            if action.startsServer, startingKey == status.answerKey, let answer {
                accepted = answer
                observedAttempt = answer.attemptId
            }
        } catch {
            guard generation == operation else { return }
            self.error = error.localizedDescription
            // A lost reply can still mean the server accepted the press. Refresh without a replay.
            if !(error is URLError) { startingKey = nil }
        }
        guard generation == operation else { return }
        await refresh()
        guard generation == operation else { return }
        inFlight = false
    }
}

private extension PanelsUpdateAction {
    var startsServer: Bool {
        switch self {
        case .install, .retryServer: true
        case .retryMachine, .retryMachines: false
        }
    }
}

/// Update records live outside the database, so foreground reads also use a timer.
/// The shell owns this task and cancels it when its foreground run ends.
@MainActor enum UpdateStatusRefresh {
    static func follow(current: () -> PanelsUpdateStatus?, refresh: () async -> Void,
                       wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        while !Task.isCancelled {
            let status = current()
            let active = status?.state == "updating" || status?.machines.contains { $0.state == "updating" } == true
            do { try await wait(active ? 3 : 30) } catch { return }
            guard !Task.isCancelled else { return }
            await refresh()
        }
    }
}
