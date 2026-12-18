import Foundation

/// Recognition may return after Stop or Cancel. Only the current capture may
/// produce draft text, and only finishing releases its buffered words.
struct ConversationSpeechDraft {
    private(set) var generation = 0
    private var words = ""
    mutating func begin() -> Int { cancel(); return generation }
    mutating func receive(_ text: String, generation: Int) {
        guard generation == self.generation else { return }
        words = text
    }
    mutating func finish(generation: Int) -> String? {
        guard generation == self.generation else { return nil }
        let result = words.trimmingCharacters(in: .whitespacesAndNewlines)
        cancel()
        return result
    }
    mutating func cancel() { generation += 1; words = "" }
}
