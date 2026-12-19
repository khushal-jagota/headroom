import SwiftUI
import WidgetKit

/// The colours of the approved design: the web tones, and the accent as the summary uses it.
enum ReviewActivityTone {
    static let strong = Color(red: 0xec / 255, green: 0xec / 255, blue: 0xec / 255)
    static let secondary = Color(red: 0xa7 / 255, green: 0xa7 / 255, blue: 0xa7 / 255)
    static let tertiary = Color(red: 0x8c / 255, green: 0x8c / 255, blue: 0x8c / 255)
    static let accentBright = Color(red: 0x9a / 255, green: 0xad / 255, blue: 0xd2 / 255)
    static let paper = Color(red: 250 / 255, green: 249 / 255, blue: 246 / 255)
    static let paperTitle = Color(red: 31 / 255, green: 30 / 255, blue: 28 / 255)
    static let paperDetail = Color(red: 113 / 255, green: 108 / 255, blue: 100 / 255)
    static let card = Color(red: 16 / 255, green: 16 / 255, blue: 16 / 255).opacity(0.86)
}

/// The count rolls when it changes. Nothing else on the card moves.
private struct RollingCount: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let count: Int
    var body: some View {
        Text("\(count)")
            .contentTransition(.numericText(value: Double(count)))
            .animation(reduceMotion ? nil : PanelsSpring.state.animation, value: count)
    }
}

/// Two lines, as the Review summary writes them: the lead, then the detail beneath it.
struct ReviewHero: View {
    let state: ReviewActivityAttributes.ContentState
    let size: CGFloat
    /// The expanded Island may carry the card that just arrived. The Lock Screen never does.
    var showsArrival = false
    var onPaper = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if let lead = state.lead {
                    HStack(spacing: 0) {
                        RollingCount(count: lead.count)
                        Text(lead.suffix)
                    }
                } else {
                    Text("All clear.")
                }
            }
            .font(.system(size: size, weight: .bold))
            .foregroundStyle(onPaper ? ReviewActivityTone.paperTitle : ReviewActivityTone.strong)
            Text(showsArrival ? state.arrivedTitle ?? state.detail : state.detail)
                .font(.system(size: size, weight: .semibold))
                .foregroundStyle(onPaper ? ReviewActivityTone.paperDetail : ReviewActivityTone.tertiary)
                .lineLimit(1)
        }
        .tracking(-0.025 * size)
        .monospacedDigit()
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The Lock Screen card: two lines at about 31pt in the system appearance, with no app icon.
struct ReviewLockScreenView: View {
    let state: ReviewActivityAttributes.ContentState
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        ReviewHero(state: state, size: 31, onPaper: scheme == .light)
            .activityBackgroundTint(scheme == .light ? ReviewActivityTone.paper : ReviewActivityTone.card)
            .padding(.horizontal, 22)
            .padding(.vertical, 20)
    }
}

/// What sits at the trailing edge of the compact Island, and alone in the minimal one: the
/// new cards in the accent, or, when only skipped cards wait, those in the quiet tone.
struct ReviewIslandCount: View {
    let state: ReviewActivityAttributes.ContentState
    var body: some View {
        if state.isClear {
            Image(systemName: "checkmark")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(ReviewActivityTone.tertiary)
        } else {
            RollingCount(count: state.onlySkipped ? state.wording!.skippedCount : state.wording?.newCount ?? state.count)
                .font(.system(size: 17, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(state.onlySkipped ? ReviewActivityTone.tertiary : ReviewActivityTone.accentBright)
        }
    }
}

struct ReviewIslandLabel: View {
    var body: some View {
        Text("Review")
            .font(.system(size: 14, weight: .semibold))
            .tracking(-0.14)
            .foregroundStyle(ReviewActivityTone.secondary)
    }
}

/// The expanded Island, at 26pt. A new card puts its title on the second line.
struct ReviewIslandExpanded: View {
    let state: ReviewActivityAttributes.ContentState
    var body: some View {
        ReviewHero(state: state, size: 26, showsArrival: true)
            .padding(.horizontal, 6)
            .padding(.top, 4)
    }
}
