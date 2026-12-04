import Foundation

/// The Review summary's words for its new and skipped cards. Review's summary and the Live
/// Activity both say them, so the two can never read differently.
struct ReviewCountWording: Equatable, Sendable {
    let newCount: Int
    let skippedCount: Int

    /// The first line's number and the words after it, or nil when nothing waits.
    var lead: (count: Int, suffix: String)? {
        if newCount > 0 && skippedCount > 0 { return (newCount + skippedCount, " to review.") }
        if newCount > 0 { return (newCount, " new.") }
        if skippedCount > 0 { return (skippedCount, " skipped.") }
        return nil
    }
    var headline: String { lead.map { "\($0.count)\($0.suffix)" } ?? "All clear." }
    var detail: String {
        if newCount > 0 && skippedCount > 0 { return "\(newCount) new, \(skippedCount) skipped." }
        if newCount > 0 { return "Ready to review." }
        if skippedCount > 0 { return "Nothing new." }
        return "Nothing to review."
    }
}

/// What the Review Live Activity shows. The server pushes this as the activity's
/// `content-state`, so every key here must match the server's payload exactly.
struct ReviewActivityContentState: Codable, Hashable {
    /// Cards waiting, as the Review summary counts them: new and skipped together.
    var count: Int
    /// The skipped part of `count`. Nil from a server that does not send it: then nothing
    /// says which cards are new, so the words stay neutral.
    var skipped: Int? = nil
    /// The card that just arrived. Only the expanded Island shows it.
    var arrivedTitle: String?

    /// Review's words for these counts, or nil when the server did not say what is skipped.
    var wording: ReviewCountWording? {
        skipped.map { ReviewCountWording(newCount: max(0, count - $0), skippedCount: min(count, $0)) }
    }
    var isClear: Bool { count == 0 }
    /// The first line's number and the words after it, or nil when nothing waits.
    var lead: (count: Int, suffix: String)? {
        guard let wording else { return isClear ? nil : (count, " to review.") }
        return wording.lead
    }
    var headline: String { lead.map { "\($0.count)\($0.suffix)" } ?? "All clear." }
    /// The second line, in the Review summary's voice.
    var detail: String { wording?.detail ?? (isClear ? "Nothing to review." : "Ready to review.") }
    /// Only skipped cards wait: the Island shows them in the quiet tone, never as new.
    var onlySkipped: Bool { wording.map { $0.newCount == 0 && $0.skippedCount > 0 } ?? false }
}
