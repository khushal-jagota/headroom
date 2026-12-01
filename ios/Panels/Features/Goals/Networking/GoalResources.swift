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
    /// One part of a holder page's charts read: part 0 is what the page shows when it
    /// opens, each chart in Month or its smallest unit. Later parts are the other ranges and
    /// tabs (server/goals/views.ts). An empty `chart_ranges` asks for each chart's own choices.
    static func holderReadings(_ holder: GoalHolder, part: Int) -> ResourceRegistration<GoalReadings> {
        .init(key: holder.pagePath + "/readings?part=\(part)&chart_ranges=%7B%7D", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds, nextRefreshAt: { $0.nextRefreshAt })
    }
}
