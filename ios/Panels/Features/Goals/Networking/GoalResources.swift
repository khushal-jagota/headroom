import Foundation

/// Goals declare their read dependencies without teaching the resource core about Goals.
enum GoalResources {
    static let list = ResourceRegistration<GoalsResponse>(key: "/api/goals", nextRefreshAt: { $0.nextRefreshAt })
    static let projects = ResourceRegistration<GoalJSON>(key: "/api/projects?detail=full", versioned: false)
    static let managers = ResourceRegistration<ManagersResponse>(key: "/api/managers?detail=summary&limit=30&offset=0&settled=false", versioned: false)
    static func goal(_ id: String) -> ResourceRegistration<GoalRecord> {
        .init(key: "/api/goals/\(id)", nextRefreshAt: { $0.nextRefreshAt })
    }
    static func readings(_ id: String) -> ResourceRegistration<GoalReadings> {
        .init(key: "/api/goals/\(id)/readings", nextRefreshAt: { $0.nextRefreshAt })
    }
    static func holderConversation(_ holder: GoalHolder) -> ResourceRegistration<GoalJSON> {
        .init(key: holder.kind == .chief ? "/api/chief/conversation" : "/api/managers/\(holder.id!)/workspace", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    }
    static func holder(_ holder: GoalHolder) -> ResourceRegistration<HolderPage> {
        .init(key: holder.pagePath, versioned: holder.kind == .chief, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    }
    /// The charts read of a holder page for the charts on screen: `show` names each chart
    /// once, in its range. A key too long for the server reads every chart.
    static func holderReadings(_ holder: GoalHolder, shown: [String: String]) -> ResourceRegistration<GoalReadings> {
        let path = holder.pagePath + "/readings"
        let byRange = Dictionary(grouping: shown.keys.sorted()) { shown[$0]! }
        var key = path
        if let data = try? JSONSerialization.data(withJSONObject: byRange, options: [.sortedKeys, .withoutEscapingSlashes]),
           let show = String(data: data, encoding: .utf8)?.addingPercentEncoding(withAllowedCharacters: queryValue) {
            let selected = path + "?show=" + show
            if selected.count <= maximumKeyLength { key = selected }
        }
        return .init(key: key, versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds, nextRefreshAt: { $0.nextRefreshAt })
    }
    /// The versioned route refuses longer keys (server/resource_versions/configuration.ts).
    private static let maximumKeyLength = 2048
    private static let queryValue = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
}
