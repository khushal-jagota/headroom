import SwiftUI

struct PageChecklist: View {
    let block: PageJSON
    let session: PageSession
    var supplementary = false
    var preview = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var opened: Bool
    @State private var expanded: String?
    @State private var completedOpen = false
    @State private var held: Set<String> = []
    @State private var optimistic: [String: Bool] = [:]
    /// The checklist starts in the state it shows, so nothing turns or folds as it appears.
    init(block: PageJSON, session: PageSession, supplementary: Bool = false, preview: Bool = false) {
        self.block = block; self.session = session; self.supplementary = supplementary; self.preview = preview
        _opened = State(initialValue: !supplementary)
        _expanded = State(initialValue: block["items"].array.first { $0["state"].text != "done" }?.id)
    }
    private var items: [PageJSON] { block["items"].array }
    private var doneCount: Int { items.filter { $0["state"].text == "done" }.count }
    private var allDone: Bool { !items.isEmpty && doneCount == items.count }
    private var complete: [PageJSON] { items.filter { $0["state"].text == "done" && !held.contains($0.id) } }
    private var remaining: [PageJSON] { items.filter { $0["state"].text != "done" || held.contains($0.id) } }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.bodyCollapse)) { opened.toggle() }
            } label: {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().stroke(PanelsTheme.PageKit.meter, lineWidth: 2)
                        Circle().trim(from: 0, to: items.isEmpty ? 0 : Double(doneCount) / Double(items.count)).stroke(allDone ? PanelsTheme.success : PanelsTheme.muted, style: .init(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
                            .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.standardDuration), value: doneCount)
                        ChecklistTick().trim(from: 0, to: allDone ? 1 : 0).stroke(PanelsTheme.success, style: .init(lineWidth: 1.5, lineCap: .round, lineJoin: .round)).frame(width: 24, height: 24)
                            .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.standardDuration), value: allDone)
                    }.frame(width: 32, height: 32)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(allDone ? block["doneTitle"].string ?? "All items done" : block["title"].string ?? "Checklist")
                            .id(allDone).panelsScaledFont(size: 17, weight: .medium).foregroundStyle(PanelsTheme.strong).transition(.asymmetric(insertion: .offset(y: reduceMotion ? 0 : 6).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.summaryEnterDuration)), removal: .offset(y: reduceMotion ? 0 : -6).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.1) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.headingExitDuration))))
                        Text("\(doneCount) of \(items.count) done").id(doneCount).panelsScaledFont(size: 12).foregroundStyle(PanelsTheme.PageKit.faint)
                            .transition(.asymmetric(insertion: .offset(y: reduceMotion ? 0 : 8).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.summaryEnterDuration)), removal: .offset(y: reduceMotion ? 0 : -8).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.1) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.countExitDuration))))
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.up").font(.system(size: 12)).rotationEffect(.degrees(opened ? 0 : 180)).foregroundStyle(PanelsTheme.PageKit.faint).animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.chevronDuration), value: opened)
                }.padding(supplementary ? 16 : 24).contentShape(Rectangle())
            }.buttonStyle(.plain).systemCopyText(allDone ? block["doneTitle"].string ?? "All items done" : block["title"].string ?? "Checklist").accessibilityValue(opened ? "Expanded" : "Collapsed")
            if opened {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(remaining, id: \.id) { item in row(item, filed: false).transition(.opacity) }
                    if !complete.isEmpty {
                        Button {
                            withAnimation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.panelCollapse)) { completedOpen.toggle() }
                        } label: {
                            HStack(spacing: 0) { ZStack { Text("\(complete.count)").id(complete.count).transition(.asymmetric(insertion: .offset(y: reduceMotion ? 0 : 8).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.summaryEnterDuration)), removal: .offset(y: reduceMotion ? 0 : -8).combined(with: .opacity).animation(reduceMotion ? .linear(duration: 0.1) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.countExitDuration)))) }; Text(" completed"); Spacer(); Image(systemName: "chevron.down").rotationEffect(.degrees(completedOpen ? 180 : 0)) }.font(.system(size: 13)).foregroundStyle(PanelsTheme.PageKit.faint).frame(minHeight: 44)
                        }.buttonStyle(.plain)
                        if completedOpen { ForEach(complete, id: \.id) { row($0, filed: true) } }
                    }
                }.padding(.horizontal, 16).padding(.bottom, 16).transition(.opacity)
            }
        }.background(PanelsTheme.PageKit.surface, in: RoundedRectangle(cornerRadius: 24))
            .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(PanelsTheme.PageKit.border))
            .onAppear { opened = !supplementary; expanded = items.first { $0["state"].text != "done" }?.id }
            .accessibilityElement(children: .contain).accessibilityIdentifier("page-checklist-\(block.id)")
    }
    private func row(_ item: PageJSON, filed: Bool) -> some View {
        let done = optimistic[item.id] ?? (item["state"].text == "done")
        let current = !filed && expanded == item.id
        return HStack(alignment: .top, spacing: 8) {
            Button { tick(item, done: !done) } label: {
                ZStack {
                    // assets/tokens.css timings: border 90 ms, fill 240 ms (opacity 90 ms linear), tick 150 ms after 50 ms.
                    Circle().stroke(done ? PanelsTheme.strong : PanelsTheme.faint, lineWidth: 1.5).frame(width: 20, height: 20)
                        .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(0.09), value: done)
                    Circle().fill(PanelsTheme.strong).frame(width: 21.5, height: 21.5).scaleEffect(done ? 1 : 0.6)
                        .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.standardDuration), value: done)
                        .opacity(done ? 1 : 0).animation(reduceMotion ? nil : .linear(duration: 0.09), value: done)
                    ChecklistTick().trim(from: 0, to: done ? 1 : 0).stroke(PanelsTheme.PageKit.recessed, style: .init(lineWidth: 1.75, lineCap: .round, lineJoin: .round)).frame(width: 22, height: 22)
                        .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.tickDuration).delay(PanelsTheme.PageKit.tickDelay), value: done)
                        .opacity(done ? 1 : 0).animation(reduceMotion ? nil : .linear(duration: 0.09).delay(PanelsTheme.PageKit.tickDelay), value: done)
                }.frame(width: 36, height: 44).contentShape(Rectangle())
            }.buttonStyle(ChecklistPressStyle()).disabled(preview || session.busy)
                .accessibilityLabel(item["label"].text).accessibilityValue(done ? "Done" : "Not done")
                .accessibilityIdentifier("page-check-\(item.id)")
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Button {
                        withAnimation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.panelCollapse)) { expanded = expanded == item.id ? nil : item.id }
                    } label: {
                        Text(item["label"].text).panelsScaledFont(size: 13, weight: .medium)
                            .overlay(alignment: .leading) { Rectangle().fill(PanelsTheme.PageKit.faint).frame(height: 1).scaleEffect(x: done ? 1 : 0, y: 1, anchor: .leading).animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.standardDuration), value: done) }
                            .foregroundStyle(done ? PanelsTheme.PageKit.faint : PanelsTheme.strong)
                            .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(0.15), value: done)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }.buttonStyle(.plain).systemCopyText(item["label"].text).disabled(filed)
                    PageDateControl(value: item["deadline"].string, label: "Item deadline", tone: PagePresentation.deadlineTone(item["deadline"].string, completed: done, today: session.statusDate), revision: session.revision) { date, revision in
                        await session.updateBlock(block.id, revision: revision) { old in
                            old.setting("items", .array(old["items"].array.map { $0.id == item.id ? $0.setting("deadline", date.map(PageJSON.string) ?? .null) : $0 }))
                        }
                        if session.saveError == nil { Haptics.play(.success) }
                    }.font(.system(size: 12)).disabled(preview || session.busy)
                }
                if current {
                    VStack(alignment: .leading, spacing: 12) {
                        if let detail = item["detail"].string, !detail.isEmpty { Text(detail).textSelection(.enabled).font(.system(size: 13)).foregroundStyle(PanelsTheme.PageKit.faint) }
                        if item["state"].text == "blocked", !done { Text("Blocked").textSelection(.enabled).font(.system(size: 12)).foregroundStyle(PanelsTheme.PageKit.attention) }
                        if let action = item["action"].string, !action.isEmpty {
                            Button { tick(item, done: true) } label: { Label(action, systemImage: "arrow.right") }.font(.system(size: 13)).disabled(preview || session.busy)
                        }
                    }.padding(.bottom, 16).transition(.opacity)
                }
            }
        }.padding(.horizontal, 8).background(current ? PanelsTheme.PageKit.raised.opacity(0.6) : .clear, in: RoundedRectangle(cornerRadius: 8))
    }
    private func tick(_ item: PageJSON, done: Bool) {
        guard !preview, !session.busy else { return }
        Haptics.play(.selection)
        optimistic[item.id] = done; if done { held.insert(item.id) }
        Task {
            await session.updateBlock(block.id) { old in old.setting("items", .array(old["items"].array.map { $0.id == item.id ? $0.setting("state", .string(done ? "done" : "open")) : $0 })) }
            // A failed write plays its error where the page shows it (PageSaveFailure).
            guard session.saveError == nil else { optimistic[item.id] = nil; held.remove(item.id); return }
            if done, items.allSatisfy({ optimistic[$0.id] ?? ($0["state"].text == "done") }) { Haptics.play(.success) }
            // PageChecklist.svelte holds a ticked item for 720 ms once its write is accepted.
            if done, !reduceMotion { try? await Task.sleep(for: .seconds(PanelsTheme.PageKit.checkedHold)) }
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? .linear(duration: 0.15) : PanelsTheme.PageKit.cubicOut(PanelsTheme.PageKit.itemCollapse)) {
                optimistic[item.id] = nil; held.remove(item.id)
                if done, expanded == item.id {
                    let accepted = PagePresentation.checklists(session.page?["blocks"].array ?? []).first { $0.id == block.id }
                    expanded = PagePresentation.nextChecklistItem(accepted ?? block, after: item.id)
                }
                if !done { expanded = item.id }
            }
        }
    }
}
private struct ChecklistTick: Shape {
    func path(in r: CGRect) -> Path { var p = Path(); p.move(to: .init(x: r.width * 0.3, y: r.height * 0.5)); p.addLine(to: .init(x: r.width * 0.45, y: r.height * 0.65)); p.addLine(to: .init(x: r.width * 0.7, y: r.height * 0.35)); return p }
}
private struct ChecklistPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.scaleEffect(configuration.isPressed && !reduceMotion ? 0.92 : 1)
            .animation(reduceMotion ? nil : PanelsTheme.PageKit.appEase(PanelsTheme.PageKit.pressDuration), value: configuration.isPressed)
    }
}
