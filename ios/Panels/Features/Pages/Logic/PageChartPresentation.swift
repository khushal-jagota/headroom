import Foundation

struct PageChartDatum: Equatable, Identifiable, Sendable {
    let id: String
    var label: String
    var values: [String: Double] = [:]
    var position: Double? = nil
    var breakBefore = false
    var comparison: Bool? = nil
    var observation: PageJSON = .null
    var evidence: PageJSON = .null
}
struct PageCounterPart: Identifiable, Equatable, Sendable {
    let id: String
    let text: String
    let digit: Int?
}

struct PageChartHeadline: Equatable, Sendable {
    var value: Double?
    var target: Double?
    var label: String?
    var missingCount = 0
    var comparison: Bool? = nil
    var difference: Double? = nil
    var evidence: [PageJSON] = []
    var figureLabel: String? = nil
}

/// Port of charts/presentation.ts. No device calendar, view state or network.
enum PageChartPresentation {
    /// The gap between bars is a quarter of each bar's slot, at most 8 pt, so many bars
    /// keep a width. The gap between side-by-side series scales the same way, at most 2 pt.
    static func barGaps(width: Double, count: Int) -> (bars: Double, series: Double) {
        let bars = min(8, width / Double(max(count, 1)) / 4)
        return (bars, bars / 4)
    }
    static func suffix(_ block: PageJSON) -> String {
        if let explicit = block["format"]["suffix"].string { return explicit }
        let unit = block["unit"].text
        return unit.first?.isLetter == true ? " " + unit : unit
    }
    static func number(_ value: Double, decimals: Int = 0, trim: Bool = false) -> String {
        let f = NumberFormatter(); f.locale = Locale(identifier: "en_US"); f.numberStyle = .decimal
        f.maximumFractionDigits = decimals; f.minimumFractionDigits = trim ? 0 : decimals
        return f.string(from: NSNumber(value: value)) ?? "—"
    }
    static func format(_ block: PageJSON, _ value: Double?, trim: Bool = false) -> String {
        guard let value, value.isFinite else { return "—" }
        return block["format"]["prefix"].text + number(value, decimals: Int(block["format"]["decimals"].number ?? 0), trim: trim) + suffix(block)
    }
    /// Keep integer and fractional places stable even when precision or grouping changes.
    static func counterParts(_ block: PageJSON, value: Double?) -> [PageCounterPart] {
        guard let value, value.isFinite else { return [.init(id: "missing", text: "—", digit: nil)] }
        let numeric = number(value, decimals: Int(block["format"]["decimals"].number ?? 0))
        var integer = numeric.prefix { $0 != "." }.filter { $0.wholeNumberValue != nil }.count
        var fraction = 0, decimal = false
        var result: [PageCounterPart] = []
        if !block["format"]["prefix"].text.isEmpty { result.append(.init(id: "prefix", text: block["format"]["prefix"].text, digit: nil)) }
        for (index, character) in numeric.enumerated() {
            let key: String
            if character.wholeNumberValue != nil {
                if decimal { key = "f\(fraction)"; fraction += 1 }
                else { integer -= 1; key = "i\(integer)" }
            } else if character == "." { decimal = true; key = "decimal" }
            else if character == "," { key = "g\(integer)" }
            else { key = "symbol\(index)" }
            result.append(.init(id: key, text: String(character), digit: character.wholeNumberValue))
        }
        if !suffix(block).isEmpty { result.append(.init(id: "suffix", text: suffix(block), digit: nil)) }
        return result
    }
    private static func manualPrecision(_ block: PageJSON, value: Double) -> Int {
        let parts = String(value).lowercased().split(separator: "e")
        let fraction = value.rounded(.towardZero) == value ? 0 : parts[0].split(separator: ".").dropFirst().first?.count ?? 0
        return max(Int(block["format"]["decimals"].number ?? 0), fraction - (parts.count > 1 ? Int(parts[1]) ?? 0 : 0))
    }
    static func manualLiteral(_ block: PageJSON, value: Double?) -> String? {
        guard let value, manualPrecision(block, value: value) > 20 else { return nil }
        return String(value) + suffix(block)
    }
    static func manualDisplayBlock(_ block: PageJSON, value: Double?) -> PageJSON {
        guard let value else { return block }
        let decimals = min(20, manualPrecision(block, value: value))
        let format = (block["format"].isNull ? PageJSON.object([:]) : block["format"]).setting("decimals", .number(Double(decimals)))
        return block.setting("format", format)
    }
    /// The data set of each bound chart on a page.
    static func chartDatasets(_ blocks: [PageJSON]) -> [String: String] {
        var found: [String: String] = [:]
        for block in blocks {
            if block["type"].text == "chart", block["binding"].kind == "dataset" { found[block.id] = block["binding"]["dataset_id"].text }
            found.merge(chartDatasets(block["blocks"].array)) { first, _ in first }
            for view in block["views"].array { found.merge(chartDatasets(view["blocks"].array)) { first, _ in first } }
        }
        return found
    }
    /// The parts of a holder page's charts read that have arrived, as one answer. A chart holds
    /// every range its parts brought, and the raw results of its data set from those parts.
    static func mergeParts(_ parts: [PageReadings?], datasets: [String: String]) -> PageReadings? {
        guard let first = parts.first ?? nil else { return nil }
        var inputs: [String: [(PageJSON, [PageJSON])]] = [:]
        var values: [String: PageJSON] = [:], valueOrder: [String] = []
        var sources: [String: PageJSON] = [:], sourceOrder: [String] = []
        var covered: [String] = []
        for case let part? in parts {
            covered += part.chartIds ?? []
            for value in part.values {
                let key = value["measure_id"].text + "|" + value["date"].text
                if values[key] == nil { valueOrder.append(key) }
                values[key] = value
            }
            for source in part.sources {
                let key = source["source_id"].text
                if sources[key] == nil { sourceOrder.append(key) }
                sources[key] = source
            }
            for (id, projection) in part.charts { inputs[id, default: []].append((projection, part.datasetResults ?? [])) }
        }
        let order = ["week", "month", "all", "daily", "weekly", "monthly"]
        var charts: [String: PageJSON] = [:]
        for (id, list) in inputs {
            var chart = list[0].0
            if chart.kind == "category" {
                var seen = Set<String>()
                let ranges = list.flatMap { $0.0["ranges"].array }.filter { seen.insert($0.id).inserted }
                    .sorted { (order.firstIndex(of: $0.id) ?? 3) < (order.firstIndex(of: $1.id) ?? 3) }
                var byDate: [String: PageJSON] = [:]
                if let dataset = datasets[id] {
                    for (_, results) in list { for result in results where result["dataset_id"].text == dataset { byDate[result["date"].text] = result } }
                }
                chart = chart.setting("ranges", .array(ranges)).setting("dataset_results", .array(byDate.keys.sorted().map { byDate[$0]! }))
            }
            charts[id] = chart
        }
        return PageReadings(pageId: first.pageId, revision: first.revision, status: first.status, statusDate: first.statusDate, nextRefreshAt: first.nextRefreshAt,
                            values: valueOrder.map { values[$0]! }, sources: sourceOrder.map { sources[$0]! }, charts: charts, tables: first.tables, parts: first.parts, chartIds: first.chartIds == nil ? nil : covered)
    }
    static let rangeLabels = ["week": "Week", "month": "Month", "all": "All time", "daily": "Daily", "weekly": "Weekly", "monthly": "Monthly"]
    private static let dayRanges = ["week", "month", "all"]
    /// The ranges a chart offers, in order. A bound chart offers the server's choices: Daily,
    /// Weekly and Monthly on a date axis, else Week, Month and All time. An authored chart
    /// offers its own ranges. A chart that follows one measure day by day keeps Week, Month and
    /// All time. Hand-written points with no ranges offer nothing.
    static func rangeChoices(_ block: PageJSON, projection: PageJSON) -> [(String, String)] {
        if !block["binding"].isNull {
            guard projection.kind == "category" else { return [] }
            let ids = projection["range_choices"].isNull ? dayRanges : projection["range_choices"].array.map(\.text)
            return ids.map { ($0, rangeLabels[$0] ?? $0) }
        }
        if !block["ranges"].array.isEmpty { return block["ranges"].array.map { ($0.id, $0["label"].text) } }
        if !block["measure_id"].isNull || !block["expectation"].isNull, ["line", "bar"].contains(block.kind) { return dayRanges.map { ($0, rangeLabels[$0]!) } }
        return []
    }
    /// The parts a held bar column's popup lists: shown, and with a reading other than 0.
    static func inspectionKeys(_ keys: [String], values: [String: Double], hidden: Set<String>) -> [String] {
        keys.filter { !hidden.contains($0) && (values[$0] ?? 0) != 0 }
    }
    /// A chart opens on Month where it has one, else on its smallest unit.
    static func openingRange(_ ids: [String]) -> String? { ids.contains("month") ? "month" : ids.first }
    static func chosenRange(_ saved: String, _ ids: [String]) -> String { ids.contains(saved) ? saved : openingRange(ids) ?? saved }
    static func categoryRange(_ projection: PageJSON, _ range: String) -> PageJSON {
        let ranges = projection["ranges"].array
        let opening = openingRange(projection["range_choices"].array.map(\.text))
        return ranges.first { $0.id == range } ?? ranges.first { $0.id == opening } ?? ranges.first { $0.id == "all" } ?? ranges.first ?? .null
    }
    /// A bar's words: its day or week start ("Nov 24"), or its month ("Nov").
    static func periodLabel(_ range: String, _ date: String?) -> String {
        guard range == "monthly", let date, let day = PagePresentation.calendarDate(date) else { return PagePresentation.date(date) }
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US"); formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "MMM"
        return formatter.string(from: day)
    }
    static func hasCountAxis(_ block: PageJSON, projection: PageJSON, range: String) -> Bool {
        let binding = block["binding"]
        guard binding.kind == "dataset", let field = binding["metric"]["field"].string, projection.kind == "category" else { return false }
        let selected = categoryRange(projection, range)
        let results = projection["dataset_results"].array.filter { $0["dataset_id"] == binding["dataset_id"] && $0["date"].text >= selected["first_date"].text && $0["date"].text <= selected["last_date"].text }
        return !results.isEmpty && results.allSatisfy { $0["output"]["fields"].array.first { $0["name"].text == field }?["kind"].text == "count" }
    }
    static func validNumber(_ value: PageJSON) -> Double? { value["status"].text == "value" ? value["value"].number : nil }
    static func selectedSeries(_ block: PageJSON, range: String, projection: PageJSON = .null) -> [PageJSON] {
        if !block["binding"].isNull {
            return categoryRange(projection, range)["series"].array.map { series in
                .object(["key": series["key"], "name": series["label"], "points": .array(series["points"].array.map { .object(["label": $0["label"], "value": validNumber($0["actual"]).map(PageJSON.number) ?? .null]) })])
            }
        }
        let selected = block["ranges"].array.first { $0.id == range }
        let series = selected?["series"].array ?? (block["series"].isNull ? block["ranges"].array.first?["series"].array ?? [] : block["series"].array)
        return block["measure_id"].isNull ? series : Array(series.prefix(1))
    }
    static func seriesKey(_ series: PageJSON, _ index: Int) -> String { series["key"].string ?? (index == 0 ? "actual" : series["name"].text) }
    static func target(_ block: PageJSON, range: String) -> Double? {
        let selected = block["ranges"].array.first { $0.id == range } ?? (block["series"].isNull ? block["ranges"].array.first : nil)
        return selected?["target"].number ?? block["target"].number
    }
    static func domain(_ block: PageJSON, range: String) -> [Double] {
        let selected = block["ranges"].array.first { $0.id == range } ?? (block["series"].isNull ? block["ranges"].array.first : nil)
        return (selected?["domain"].array ?? block["domain"].array).compactMap(\.number)
    }
    static func reference(_ block: PageJSON, date: String) -> Double? {
        let refs = block["reference"].array.sorted { $0["date"].text < $1["date"].text }
        if let exact = refs.first(where: { $0["date"].text == date }) { return exact["value"].number }
        guard let before = refs.last(where: { $0["date"].text < date }), let after = refs.first(where: { $0["date"].text > date }),
              let a = before["value"].number, let b = after["value"].number,
              let start = PagePresentation.calendarDate(before["date"].text), let end = PagePresentation.calendarDate(after["date"].text), let day = PagePresentation.calendarDate(date), end > start else { return nil }
        return a + (b - a) * day.timeIntervalSince(start) / end.timeIntervalSince(start)
    }
    static func data(_ block: PageJSON, values: [PageJSON], range: String, projection: PageJSON = .null) -> [PageChartDatum] {
        var data: [PageChartDatum] = []
        if !block["binding"].isNull {
            let selected = categoryRange(projection, range)
            for series in selected["series"].array {
                for point in series["points"].array {
                    let key = point["key"].text
                    let index: Int
                    if let found = data.firstIndex(where: { $0.id == key }) { index = found }
                    else { index = data.count; data.append(.init(id: key, label: selected["axis"].text == "date" ? periodLabel(selected.id, point["date"].string) : point["label"].text)) }
                    data[index].values[series["key"].text] = validNumber(point["actual"])
                    if let summary = selected["point_summaries"].array.first(where: { $0["key"].text == key })?["summary"] {
                        data[index].values["target"] = validNumber(summary["comparison"])
                        data[index].comparison = summary["meets_expectation"].bool
                        data[index].evidence = summary
                    }
                }
            }
        } else if !block["expectation"].isNull {
            guard projection.kind == "scalar" else { return [] }
            let today = projection["today"].text
            let cutoff = PagePresentation.calendarDate(today)?.addingTimeInterval(-Double(range == "week" ? 6 : 29) * 86400)
            for point in projection["points"].array {
                let day = point["date"].text
                if ["week", "month"].contains(range), (day > today || (PagePresentation.calendarDate(day) ?? .distantPast) < (cutoff ?? .distantPast)) { continue }
                var datum = PageChartDatum(id: day, label: PagePresentation.date(day))
                datum.values["actual"] = validNumber(point["actual"]); datum.values["target"] = validNumber(point["expected"])
                datum.breakBefore = point["break_before"].bool == true; datum.comparison = point["meets_expectation"].bool
                datum.observation = point["actual"]; datum.evidence = point
                data.append(datum)
            }
        } else {
            if let measure = block["measure_id"].string {
                let actual = values.filter { $0["measure_id"].text == measure }.sorted { $0["date"].text < $1["date"].text }
                let cutoff = actual.last.flatMap { PagePresentation.calendarDate($0["date"].text) }?.addingTimeInterval(-Double(range == "week" ? 6 : 29) * 86400)
                for value in actual {
                    let day = value["date"].text
                    if ["week", "month"].contains(range), (PagePresentation.calendarDate(day) ?? .distantPast) < (cutoff ?? .distantPast) { continue }
                    var datum = PageChartDatum(id: day, label: PagePresentation.date(day), observation: value)
                    datum.values["actual"] = value["value"].number
                    data.append(datum)
                }
            } else {
                for (seriesIndex, series) in selectedSeries(block, range: range).enumerated() {
                    for point in series["points"].array {
                        let key = point["label"].text
                        let index: Int
                        if let found = data.firstIndex(where: { $0.id == key }) { index = found }
                        else { index = data.count; data.append(.init(id: key, label: point["axis"].string ?? key)) }
                        data[index].values[seriesKey(series, seriesIndex)] = point["value"].number
                    }
                }
            }
            for index in data.indices {
                let compared = block["reference"].array.isEmpty ? target(block, range: range) : reference(block, date: data[index].id)
                data[index].values["target"] = compared
                if !block["measure_id"].isNull, let actual = data[index].values["actual"], let compared {
                    data[index].comparison = direction(block) == "atmost" ? actual <= compared : actual >= compared
                }
            }
        }
        if let first = data.first.flatMap({ PagePresentation.calendarDate($0.id) }), let last = data.last.flatMap({ PagePresentation.calendarDate($0.id) }), last > first {
            for index in data.indices { data[index].position = PagePresentation.calendarDate(data[index].id).map { $0.timeIntervalSince(first) / last.timeIntervalSince(first) } }
        }
        return data
    }
    static func direction(_ block: PageJSON) -> String { block["direction"].string ?? (block.kind == "time-budget" ? "atmost" : "atleast") }
    static func headline(_ block: PageJSON, data: [PageChartDatum], active: String? = nil, projection: PageJSON = .null, range: String = "all") -> PageChartHeadline {
        if !block["binding"].isNull {
            let selected = categoryRange(projection, range)
            let inspected = selected["point_summaries"].array.first { $0["key"].string == active && active != nil }
            let summary = inspected?["summary"] ?? selected["summary"]
            var figureLabel = inspected == nil ? selected["headline_label"].string : data.first { $0.id == active }?.label
            if inspected == nil, block["headline"].text == "most_recent", let date = summary["date"].string {
                let period = figureLabel == "Most recent week" ? "weekly" : figureLabel == "Most recent month" ? "monthly" : "daily"
                let dateLabel = periodLabel(period, date)
                figureLabel = (figureLabel ?? "") + " · " + (period == "weekly" ? "Week of " : "") + dateLabel
            }
            if inspected == nil, summary["actual"]["partial"].bool == true, let label = figureLabel { figureLabel = label + " · Some readings missing" }
            return .init(value: validNumber(summary["actual"]), target: validNumber(summary["comparison"]), label: inspected == nil ? summary["date"].string : data.first { $0.id == active }?.label, missingCount: summary["actual"]["missing_dates"].array.count, comparison: summary["meets_expectation"].bool, difference: summary["difference"].number, evidence: [summary], figureLabel: figureLabel)
        }
        if !block["expectation"].isNull {
            let reading = data.first { $0.id == (active ?? projection["summary_date"].text) }
            return .init(value: reading?.values["actual"], target: reading?.values["target"], label: reading?.label, missingCount: data.filter { $0.values["actual"] == nil }.count, comparison: reading?.comparison, difference: reading?.evidence["difference"].number, evidence: reading.map { [$0.observation, $0.evidence["expected"]] } ?? [])
        }
        let reading = data.first { $0.id == active } ?? data.last
        let series = selectedSeries(block, range: range)
        let primary = block["measure_id"].isNull ? series.first.map { seriesKey($0, 0) } ?? "actual" : "actual"
        let missing = data.filter { $0.values[primary] == nil }.count
        var value = reading?.values[primary], target = reading?.values["target"]
        var evidence = reading.map { [$0.observation] } ?? []
        if block["stacked"].bool == true || block.kind == "allocation" {
            let keys = Set(data.flatMap { $0.values.keys }).subtracting(["target"])
            value = !keys.isEmpty && keys.allSatisfy { reading?.values[$0] != nil } ? keys.reduce(0) { $0 + (reading?.values[$1] ?? 0) } : nil
        } else if block["aggregate"].text == "sum", active == nil {
            func sum(_ key: String) -> Double? { let values = data.compactMap { $0.values[key] }; return values.isEmpty ? nil : values.reduce(0, +) }
            value = sum(primary); target = sum("target"); evidence = data.map(\.observation)
        } else if ["progress", "time-budget"].contains(block.kind), (value ?? 0) < 0 { value = nil }
        return .init(value: value, target: target, label: block["aggregate"].text == "sum" && active == nil ? nil : reading?.label, missingCount: missing, evidence: evidence)
    }
    static func tone(_ block: PageJSON, headline: PageChartHeadline) -> String {
        if !block["binding"].isNull || !block["expectation"].isNull {
            guard let meets = headline.comparison else { return "neutral" }
            return meets ? "good" : block["below_target_tone"].string ?? "bad"
        }
        guard let value = headline.value, let target = headline.target else { return "neutral" }
        return (direction(block) == "atmost" ? value <= target : value >= target) ? "good" : block["below_target_tone"].string ?? "bad"
    }
    static func comparison(_ block: PageJSON, headline: PageChartHeadline) -> String {
        guard let value = headline.value, let target = headline.target else { return "" }
        let projected = !block["expectation"].isNull || !block["binding"].isNull
        if projected, headline.comparison == nil || headline.difference == nil { return "" }
        let difference = projected ? headline.difference ?? 0 : value - target
        var formattedBlock = block
        let decimals = block["comparison_decimals"].number ?? block["format"]["decimals"].number ?? 0
        var formatSpec = block["format"].isNull ? PageJSON.object([:]) : block["format"]
        formatSpec["decimals"] = .number(decimals); formattedBlock["format"] = formatSpec
        let amount = block["difference_unit"].text == "pp" ? number(abs(difference), decimals: Int(decimals)) + " pp" : format(formattedBlock, abs(difference))
        if block.kind == "progress" { return difference == 0 ? "Target reached" : amount + (difference < 0 ? " remaining" : " beyond target") }
        if block.kind == "time-budget" { return difference == 0 ? "Budget used" : amount + (difference < 0 ? " remaining" : " over budget") }
        let label = block["target_label"].string ?? (block["direction"].text == "atmost" ? "limit" : "target")
        if (projected ? difference == 0 : abs(difference) < 0.0001), block.kind != "bar", block["aggregate"].isNull { return "On " + label }
        if difference < 0, block["direction"].text == "atmost", block["within_limit_label"].text == "remaining" { return amount + " remaining" }
        if difference < 0, block["direction"].text != "atmost", label == "target", block["shortfall_label"].text == "to target" { return amount + " to target" }
        let relation = block["direction"].text == "atmost" ? (difference <= 0 ? "under" : "over") : (difference >= 0 ? "above" : "below")
        return amount + " " + relation + " " + label
    }
    static func axisTick(_ block: PageJSON, _ value: Double) -> String {
        let prefix = block["format"]["prefix"].text
        let unit = suffix(block)
        let f = NumberFormatter(); f.locale = Locale(identifier: "en_US"); f.numberStyle = .decimal
        f.usesSignificantDigits = true; f.maximumSignificantDigits = 12; f.usesGroupingSeparator = !prefix.isEmpty
        // Axis labels shorten from 1,000 up (600k, 1.5M); readings keep full precision.
        let (scaled, scale) = abs(value) >= 1_000_000 ? (value / 1_000_000, "M") : abs(value) >= 1000 ? (value / 1000, "k") : (value, "")
        return prefix + (f.string(from: NSNumber(value: scaled)) ?? "—") + scale + (!prefix.isEmpty || unit == "%" ? unit : "")
    }
    static func allocationSummary(_ block: PageJSON, data: [PageChartDatum], projection: PageJSON, range: String) -> String {
        let series = selectedSeries(block, range: range, projection: projection)
        let selected = categoryRange(projection, range)
        let bound = !block["binding"].isNull
        let values: [Double?] = bound ? selected["series"].array.map { validNumber($0["summary"]) } : series.enumerated().map { data.last?.values[seriesKey($0.element, $0.offset)] }
        guard values.allSatisfy({ $0 != nil }) else { return bound ? "Some category readings are unavailable" : "Current reading unavailable" }
        let total = bound ? validNumber(selected["summary"]["actual"]) : values.compactMap { $0 }.reduce(0, +)
        guard let total else { return "Current reading unavailable" }; guard total > 0 else { return "" }
        let shares = values.map { ($0 ?? 0) / total * 100 }
        var rounded = shares.map { Int(floor($0)) }
        if !bound {
            let remainder = max(0, 100 - rounded.reduce(0, +))
            for index in shares.indices.sorted(by: { let a = shares[$0] - Double(rounded[$0]), b = shares[$1] - Double(rounded[$1]); return a == b ? $0 < $1 : a > b }).prefix(remainder) { rounded[index] += 1 }
        }
        return shares.indices.sorted { shares[$0] == shares[$1] ? $0 < $1 : shares[$0] > shares[$1] }.map { index in
            (bound ? number(shares[index], decimals: 1, trim: true) : String(rounded[index])) + "% " + series[index]["name"].text.lowercased()
        }.joined(separator: " · ")
    }
}
