import ActivityKit
import Foundation

/// Enumerate before token callbacks. ActivityKit can retain ended and stale cards.
@MainActor final class ReviewLiveActivityController {
    static let shared = ReviewLiveActivityController()
    private var pushToStart: String?
    private var tokens: [String: String] = [:]
    private var followed = Set<String>()
    private var ending = Set<String>()
    private var watching = false
    private var changed: (LiveActivityTokens) -> Void = { _ in }

    func watch(changed: @escaping (LiveActivityTokens) -> Void) {
        self.changed = changed
        if let token = Activity<ReviewActivityAttributes>.pushToStartToken { pushToStart = Self.hex(token) }
        refreshInventory()
        guard !watching else { return }
        watching = true
        Task { [weak self] in
            for await data in Activity<ReviewActivityAttributes>.pushToStartTokenUpdates {
                self?.pushToStart = Self.hex(data)
                self?.refreshInventory()
            }
        }
        Task { [weak self] in
            for await activity in Activity<ReviewActivityAttributes>.activityUpdates {
                self?.follow(activity)
                self?.refreshInventory()
            }
        }
    }

    func refreshInventory() {
        let activities = Activity<ReviewActivityAttributes>.activities
        for activity in activities { follow(activity) }
        let inventory = activities.map {
            LiveActivityTokens.Activity(id: $0.id, generation: $0.attributes.generation.map(Int.init), state: Self.state($0.activityState))
        }
        let snapshot = ReviewActivityInventory.snapshot(activities: inventory, tokens: tokens, pushToStart: pushToStart)
        changed(snapshot)
        for activity in activities where activity.id != snapshot.selectedActivityID && !ending.contains(activity.id) {
            ending.insert(activity.id)
            Task { [weak self] in
                await activity.end(nil, dismissalPolicy: .immediate)
                self?.refreshInventory()
            }
        }
    }

    private func follow(_ activity: Activity<ReviewActivityAttributes>) {
        guard followed.insert(activity.id).inserted else { return }
        if let token = activity.pushToken { tokens[activity.id] = Self.hex(token) }
        Task { [weak self] in
            for await data in activity.pushTokenUpdates {
                self?.tokens[activity.id] = Self.hex(data)
                self?.refreshInventory()
            }
        }
        Task { [weak self] in
            for await _ in activity.activityStateUpdates { self?.refreshInventory() }
        }
    }

    private static func state(_ state: ActivityState) -> String {
        switch state {
        case .active: "active"
        case .stale: "stale"
        case .ended: "ended"
        case .dismissed: "dismissed"
        @unknown default: "stale"
        }
    }
    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}
