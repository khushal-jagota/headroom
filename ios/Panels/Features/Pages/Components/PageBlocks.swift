import SwiftUI

/// Recursive native renderer for the twelve Page block kinds.
struct PageBlocks: View {
    let blocks: [PageJSON]
    let session: PageSession
    var body: some View {
        let shown = blocks.filter { $0.type != "tickets" }
        // Blocks stand 32 apart. A text block that follows a text block stands 8 below it, so a list reads as a list.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, block in
                PageBlock(block: block, session: session)
                    .padding(.top, index == 0 ? 0 : block.type == "text" && shown[index - 1].type == "text" ? 8 : 32)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
private struct PageBlock: View {
    let block: PageJSON
    let session: PageSession
    @State private var selectedView: String?
    @ViewBuilder var body: some View {
        switch block.type {
        case "text": text(block["text"].text, markdown: true)
        case "chart": PageChart(block: block, session: session)
        case "checklist": PageChecklist(block: block, session: session, supplementary: true)
        case "grid": PageBlocks(blocks: block["blocks"].array, session: session)
        case "section":
            VStack(alignment: .leading, spacing: 20) {
                text(block["title"].text).panelsScaledFont(size: 16, weight: .semibold).foregroundStyle(PanelsTheme.muted)
                if let summary = block["summary"].string { text(summary).font(.footnote).foregroundStyle(PanelsTheme.PageKit.faint) }
                if block["views"].array.isEmpty { PageBlocks(blocks: block["blocks"].array, session: session) } else { views }
            }
        case "segmented": views
        case "table": PageTable(block: block, reading: session.readings?.tables?[block.id])
        case "callout":
            VStack(alignment: .leading, spacing: 12) {
                if let title = block["title"].string { text(title).panelsScaledFont(size: 15, weight: .medium) }
                text(block["text"].text).panelsScaledFont(size: 15).foregroundStyle(PanelsTheme.muted)
            }.modifier(PagePanel()).overlay(alignment: .leading) { Capsule().fill(PanelsTheme.PageKit.tone(block["tone"].text)).frame(width: 2).padding(.vertical, 24) }
        case "metrics":
            VStack(spacing: 16) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(alignment: .top) {
                            text(item["label"].text).panelsScaledFont(size: 15)
                            if let change = item["change"].string { text(change).panelsScaledFont(size: 11).foregroundStyle(PanelsTheme.PageKit.tone(item["tone"].text)).padding(6).background(PanelsTheme.PageKit.raised, in: Capsule()) }
                        }
                        text(item["value"].text).panelsScaledFont(size: 24, relativeTo: .title, weight: .medium)
                        if let hint = item["hint"].string { text(hint).font(.caption).foregroundStyle(PanelsTheme.PageKit.faint) }
                    }.modifier(PagePanel())
                }
            }
        case "properties":
            VStack(alignment: .leading, spacing: 20) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    VStack(alignment: .leading, spacing: 8) {
                        text(item["label"].text).font(.caption).foregroundStyle(PanelsTheme.PageKit.faint)
                        text(item["value"].text).font(.subheadline).foregroundStyle(PanelsTheme.muted)
                    }
                }
            }
        case "status":
            HStack(spacing: 8) {
                Circle().fill(PanelsTheme.PageKit.tone(block["tone"].text)).frame(width: 6, height: 6)
                text(block["label"].text).panelsScaledFont(size: 15, weight: .medium)
            }.foregroundStyle(PanelsTheme.PageKit.tone(block["tone"].text))
        case "rows":
            VStack(spacing: 0) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 6) {
                            text(item["title"].text).panelsScaledFont(size: 15, weight: .medium).foregroundStyle(PanelsTheme.muted)
                            if let detail = item["detail"].string { text(detail).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.PageKit.faint) }
                        }
                        VStack(alignment: .trailing, spacing: 6) {
                            if let status = item["status"].string { text(status).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.PageKit.tone(item["tone"].text)) }
                            if let meta = item["meta"].string { text(meta).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.PageKit.faint) }
                        }.frame(maxWidth: 120)
                    }.padding(.vertical, 16)
                    if index < block["items"].array.count - 1 { Divider() }
                }
            }
        default: EmptyView()
        }
    }
    @ViewBuilder private func text(_ value: String, markdown: Bool = false) -> some View {
        if markdown { PanelsMarkdown(source: value, baseURL: session.baseURL, textSize: .page) } else { PageReadText(value: value) }
    }
    private var views: some View {
        let views = block["views"].array
        let current = views.first { $0.id == selectedView } ?? views.first
        return VStack(alignment: .leading, spacing: 24) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 20) {
                    ForEach(views, id: \.id) { view in
                        VStack(spacing: 4) {
                            Button(view["label"].text) { if current?.id != view.id { selectedView = view.id; Haptics.play(.selection) } }
                                .panelsScaledFont(size: 13, weight: .medium).foregroundStyle(current?.id == view.id ? PanelsTheme.strong : PanelsTheme.PageKit.faint)
                                .accessibilityAddTraits(current?.id == view.id ? .isSelected : [])
                            Rectangle().fill(current?.id == view.id ? PanelsTheme.muted : .clear).frame(height: 1)
                        }
                    }
                }
            }
            if let current { PageBlocks(blocks: current["blocks"].array, session: session) }
        }
    }
}

/// Phone table: one outer frame, headers and rows, original row identity
/// survives sorting. Deliberate owner exception to the web's nested table frame.
private struct PageTable: View {
    let block: PageJSON
    let reading: PageJSON?
    private var cells: [PageJSON] { reading?["rows"].array ?? block["rows"].array }
    @State private var sortColumn: Int?
    @State private var ascending = true
    private var rows: [(Int, PageJSON)] {
        let indexed = Array(cells.enumerated()).map { ($0.offset, $0.element) }
        guard let sortColumn else { return indexed }
        return indexed.sorted { a, b in
            let left = a.1.array.indices.contains(sortColumn) ? a.1.array[sortColumn].text : ""
            let right = b.1.array.indices.contains(sortColumn) ? b.1.array[sortColumn].text : ""
            let result = left.compare(right, options: [.numeric, .caseInsensitive])
            if result == .orderedSame { return a.0 < b.0 }
            return ascending ? result == .orderedAscending : result == .orderedDescending
        }
    }
    private var readingColumn: Int? {
        block["columns"].array.indices.dropFirst().last { index in
            let values = cells.compactMap { $0.array.indices.contains(index) ? $0.array[index].string : nil }.filter { $0 != "—" && !$0.isEmpty }
            return !values.isEmpty && values.allSatisfy { $0.range(of: #"^[^\p{L}]*[0-9][^\p{L}]*$"#, options: .regularExpression) != nil }
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let caption = block["caption"].string {
                PageReadText(value: caption).panelsScaledFont(size: 17, weight: .medium)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(block["columns"].array.enumerated()), id: \.offset) { index, column in
                            HStack(spacing: 6) {
                                PageReadText(value: column.text)
                                Button { Haptics.play(.selection); if sortColumn == index { ascending.toggle() } else { sortColumn = index; ascending = true } } label: { Image(systemName: sortColumn == index ? (ascending ? "arrow.up" : "arrow.down") : "arrow.up.arrow.down") }.accessibilityLabel("Sort by " + column.text)
                            }.fixedSize().font(.caption).padding(.vertical, 10)
                                .accessibilityIdentifier("table-column-" + block.id + "-" + String(index))
                        }
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                    ForEach(rows, id: \.0) { rowIndex, row in
                        GridRow {
                            ForEach(Array(row.array.enumerated()), id: \.offset) { index, cell in
                                cellView(cell, rowIndex: rowIndex, column: index)
                                    .fixedSize(horizontal: true, vertical: false).padding(.vertical, 8)
                                    .accessibilityIdentifier("table-cell-" + block.id + "-" + String(rowIndex) + "-" + String(index))
                            }
                        }
                        if rowIndex != rows.last?.0 { Divider().gridCellUnsizedAxes(.horizontal) }
                    }
                }
            }.accessibilityIdentifier("page-table-" + block.id)
            if rows.isEmpty {
                PageReadText(value: block["empty_message"].string ?? (block["binding"].kind == "dataset" && reading == nil ? "Loading table…" : "No rows")).font(.footnote).foregroundStyle(PanelsTheme.PageKit.faint)
            }
            if let notice = reading?["notice"].string {
                PageReadText(value: notice).font(.footnote).foregroundStyle(PanelsTheme.PageKit.faint)
            }
        }.modifier(PagePanel(padding: 16))
    }
    private func cellView(_ cell: PageJSON, rowIndex: Int, column: Int) -> some View {
        HStack(spacing: 4) {
            if block["cell_tones"].array.indices.contains(rowIndex), block["cell_tones"].array[rowIndex].array.indices.contains(column), let tone = block["cell_tones"].array[rowIndex].array[column].string { Circle().fill(PanelsTheme.PageKit.tone(tone)).frame(width: 4, height: 4) }
            PageReadText(value: cell.text)
                .panelsScaledFont(size: column == 0 || column == readingColumn ? 13 : 11, weight: column == 0 ? .medium : .regular)
                .foregroundStyle(column == 0 || column == readingColumn ? PanelsTheme.strong : PanelsTheme.PageKit.faint)
                .monospacedDigit()
        }
    }
}

/// One page text field, shown as plain text.
struct PageReadText: View {
    let value: String
    var body: some View { Text(value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
}
