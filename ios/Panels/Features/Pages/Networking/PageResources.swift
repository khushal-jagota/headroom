import Foundation

/// Pages declare their read dependencies without teaching the resource core about pages.
enum PageResources {
    /// Every holder's headline and its status, for the Sidebar.
    static let headlines = ResourceRegistration<HeadlinesResponse>(key: "/api/headlines", nextRefreshAt: { $0.nextRefreshAt })
    static func holder(_ holder: PageHolder) -> ResourceRegistration<HolderPage> {
        .init(key: holder.pagePath, versioned: holder.kind == .chief, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    }
    /// One part of a holder page's charts read: part 0 is what the page shows when it
    /// opens, each chart in Month or its smallest unit. Later parts are the other ranges and
    /// tabs (server/managers/pages.ts). An empty `chart_ranges` asks for each chart's own choices.
    static func holderReadings(_ holder: PageHolder, part: Int) -> ResourceRegistration<PageReadings> {
        .init(key: holder.pagePath + "/readings?part=\(part)&chart_ranges=%7B%7D", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds, nextRefreshAt: { $0.nextRefreshAt })
    }
}
