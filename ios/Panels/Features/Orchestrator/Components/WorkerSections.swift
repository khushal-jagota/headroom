import SwiftUI
import UIKit

struct WorkerSections<T: GroupedWorker>: View {
    let tickets: [T]
    let markColour: Color
    var showHistory = true
    var body: some View {
        VStack(spacing: PanelsTheme.Space.sm) {
            ForEach(WorkerGroup.allCases.filter { showHistory || ($0 != .backlogged && $0 != .done) }) { group in
                let rows = WorkerGroup.ordered(tickets.filter { WorkerGroup.classify($0) == group })
                if !rows.isEmpty || (showHistory && (group == .backlogged || group == .done)) {
                    WorkerDisclosure(title: group.title, count: rows.count, unreadCount: rows.filter { $0.conversationSignal?.messageForOwner == true }.count, initiallyExpanded: group.initiallyExpanded) {
                        WorkerRows(tickets: rows, markColour: markColour)
                    }
                }
            }
        }
    }
}

struct WorkerDisclosure<Content: View>: View {
    let title: String
    let count: Int
    let unreadCount: Int
    @ViewBuilder let content: () -> Content
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded: Bool

    init(title: String, count: Int, unreadCount: Int = 0, initiallyExpanded: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.count = count; self.unreadCount = unreadCount; self.content = content
        _expanded = State(initialValue: initiallyExpanded)
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : PanelsSpring.move.animation) { expanded.toggle() }
            } label: {
                (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: PanelsTheme.Space.sm)) : AnyLayout(HStackLayout(spacing: PanelsTheme.Space.sm))) {
                    Text(title).font(PanelsTheme.TypeScale.sectionLabel).multilineTextAlignment(.leading)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: PanelsTheme.Space.sm) }
                    Text(!expanded && unreadCount > 0 ? "\(unreadCount) unread" : count.formatted()).font(PanelsTheme.TypeScale.small).monospacedDigit().foregroundStyle(PanelsTheme.faint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .foregroundStyle(PanelsTheme.muted)
                .padding(.horizontal, AgentPageLayout.rowInset).frame(minHeight: 44)
                .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel("\(title), \(count) workers, \(unreadCount) unread")
                .accessibilityHint(expanded ? "Hides workers" : "Shows workers")
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                .accessibilityIdentifier("worker-group-\(title)")
            if expanded {
                content().transition(.opacity)
                    .padding(.vertical, PanelsTheme.Space.xs)
            }
        }.clipped()
    }
}

struct WorkerRows<T: GroupedWorker>: View {
    let tickets: [T]
    let markColour: Color
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(AppStore.self) private var store
    var body: some View {
        VStack(spacing: 0) {
            if tickets.isEmpty {
                Text("No workers").textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(PanelsTheme.Space.md)
            }
            ForEach(tickets) { ticket in
                let mark = TicketRowMark.visible(for: ticket, health: store.executorHealth)
                let group = WorkerGroup.classify(ticket).title
                let repeatsMark = group.replacingOccurrences(of: "’", with: "'").lowercased() == mark?.rawValue.lowercased()
                let title = repeatsMark ? ticket.title : "\(ticket.title), \(group)"
                NavigationLink(value: AppRoute.ticket(ticket.id)) {
                    HStack(alignment: .center, spacing: PanelsTheme.Space.md) {
                        TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId)
                        Text(ticket.title).font(PanelsTheme.TypeScale.body)
                            .foregroundStyle((ticket.awaitingApproval || ticket.awaitingAnswer || ticket.assigned || ticket.agentState == "errored" || ticket.conversationSignal?.messageForOwner == true) ? PanelsTheme.strong : PanelsTheme.faint)
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 2).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        TicketActivityMark(mark: mark, colour: markColour)
                    }.padding(.horizontal, AgentPageLayout.rowInset).padding(.vertical, PanelsTheme.Space.sm)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).systemCopyText(ticket.title).accessibilityIdentifier("worker-\(ticket.id)")
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(TicketMachine.accessibilityLabel(title, locale: ticket.locale, machineId: ticket.machineId, machines: store.machines, health: store.executorHealth))
                    .accessibilityValue(mark?.rawValue ?? "")
            }
        }
    }
}

private struct TicketActivityMark: View {
    let mark: TicketRowMark?
    let colour: Color

    var body: some View {
        ZStack {
            switch mark {
            case .message, .answer:
                Circle().fill(colour).frame(width: 8, height: 8)
            case .working, .settingUp:
                RingSpinner(size: .ticket, color: PanelsTheme.Web.tertiary)
            case .review, .agentReview, .paired, .errored:
                let agent = mark == .agentReview
                icon.stroke(mark == .errored ? PanelsTheme.Web.error : agent ? PanelsTheme.Web.tertiary : colour,
                            style: StrokeStyle(lineWidth: agent ? 1.8 : 2.4, lineCap: .round, lineJoin: .round))
                    .frame(width: 24, height: 24).scaleEffect(14.0 / 24)
            case nil: EmptyView()
            }
        }.frame(width: 14, height: 14)
    }

    // The 24-unit paths from DestinationIcon (Review), PairedIcon and TicketMark on web.
    private var icon: Path {
        Path { path in
            switch mark {
            case .paired:
                path.addEllipse(in: CGRect(x: 6, y: 5.25, width: 6.5, height: 6.5))
                path.move(to: CGPoint(x: 3.25, y: 19.25))
                path.addCurve(to: CGPoint(x: 9.25, y: 14.25), control1: CGPoint(x: 3.9, y: 16.15), control2: CGPoint(x: 6.25, y: 14.25))
                path.addCurve(to: CGPoint(x: 15.25, y: 19.25), control1: CGPoint(x: 12.25, y: 14.25), control2: CGPoint(x: 14.6, y: 16.15))
                path.move(to: CGPoint(x: 15.5, y: 5.45))
                path.addArc(center: CGPoint(x: 14.378, y: 8.5), radius: 3.25, startAngle: .degrees(-69.8), endAngle: .degrees(69.8), clockwise: false)
                path.move(to: CGPoint(x: 17.6, y: 14.55))
                path.addCurve(to: CGPoint(x: 20.75, y: 19.25), control1: CGPoint(x: 19.35, y: 15.25), control2: CGPoint(x: 20.45, y: 16.85))
            case .errored:
                path.addEllipse(in: CGRect(x: 3.75, y: 3.75, width: 16.5, height: 16.5))
                path.addLines([CGPoint(x: 12, y: 7.75), CGPoint(x: 12, y: 12.5)])
                path.addLines([CGPoint(x: 12, y: 16.1), CGPoint(x: 12, y: 16.15)])
            default:
                path.addLines([CGPoint(x: 3.75, y: 13), CGPoint(x: 8.25, y: 13), CGPoint(x: 9.75, y: 15.5),
                               CGPoint(x: 14.25, y: 15.5), CGPoint(x: 15.75, y: 13), CGPoint(x: 20.25, y: 13)])
                path.move(to: CGPoint(x: 6.4, y: 5.25))
                path.addLine(to: CGPoint(x: 17.6, y: 5.25))
                path.addQuadCurve(to: CGPoint(x: 18.56, y: 5.97), control: CGPoint(x: 18.37, y: 5.25))
                path.addLine(to: CGPoint(x: 20.25, y: 12.5))
                path.addLine(to: CGPoint(x: 20.25, y: 17.5))
                path.addArc(center: CGPoint(x: 18.5, y: 17.5), radius: 1.75, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
                path.addArc(center: CGPoint(x: 5.5, y: 17.5), radius: 1.75, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
                path.addLine(to: CGPoint(x: 3.75, y: 12.5))
                path.addLine(to: CGPoint(x: 5.44, y: 5.97))
                path.addQuadCurve(to: CGPoint(x: 6.4, y: 5.25), control: CGPoint(x: 5.63, y: 5.25))
                path.closeSubpath()
            }
        }
    }
}
