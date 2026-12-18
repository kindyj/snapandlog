import Foundation

/// The Weight screen's top row (`logRow` in public/app.js): the day a weigh-in is for, the weight as
/// typed, and Save. What the page's browser checks before the page sends anything is checked here, in
/// the same order, so the app refuses what the website refuses and sends what it sends.
public enum WeighInRow {
    /// `FIRST_DAY`: the first day the server takes, and the date picker's first.
    public static let firstDay = "2000-01-01"

    /// What Save does with a number as typed (`NumberField.check`): the weight here, and the fields of a
    /// size's form.
    public enum Check: Equatable, Sendable {
        /// Nothing typed: nothing is sent, and the cursor goes to the field, as a browser does for a
        /// `required` field and as the app does for every one.
        case empty
        /// Not sent, for this reason, said under the row.
        case refused(String)
        /// Sent as this number: here `{ weight_lb: <this> }`.
        case send(Double)
    }

    /// The page's field is `<input type="number" min="20" max="1500" step="0.1" required>`, checked as
    /// Safari checks it (`NumberField.check`).
    public static func check(_ typed: String) -> Check {
        NumberField.weight.check(typed)
    }

    /// `badLogDay(day, today)`: the page's own words for a day the server would not take, or nil. The days
    /// are compared as text, as the page compares them, so a row saved before #79 on a day such as
    /// "9999-99-99" is "not come yet".
    public static func badDay(_ day: String, today: String) -> String? {
        if isAfter(day, today) { return "That day has not come yet. Pick today or a day before it." }
        if isAfter(firstDay, day) { return "Pick a day from Jan 1, 2000 on." }
        return nil
    }

    /// `a > b` for two strings in JavaScript: by their UTF-16 code units.
    static func isAfter(_ a: String, _ b: String) -> Bool {
        b.utf16.lexicographicallyPrecedes(a.utf16)
    }

    /// How the row names the day (`pickedDay`): in the year of `today`, as `dayLabel` does ("Today",
    /// "Yesterday", or the date with a short weekday, month and day); in any other year, the date with
    /// its year too (`roadDay`). Even the day before a New Year's Day is then a date, not "Yesterday",
    /// as on the page. The app writes the date.
    public enum DayWord: Equatable, Sendable {
        case named(String)
        case date(withYear: Bool)
    }

    public static func dayWord(_ day: String, today: String) -> DayWord {
        guard Array(day.utf16.prefix(4)) == Array(today.utf16.prefix(4)) else { return .date(withYear: true) }
        if let name = TodayDay.name(of: day, today: today) { return .named(name) }
        return .date(withYear: false)
    }

    /// What Change puts in the field: `String(w.weight_lb)`.
    public static func typed(_ weightLb: Double) -> String { JS.string(weightLb) }
}

/// An `<input type="number" min max step required>` on the page, checked as Safari checks it before the
/// page's own code runs, in the order of WebKit's `InputType::validationMessage`
/// (Source/WebCore/html/InputType.cpp): text that is not a number, then nothing typed, then below the
/// minimum, above the maximum, and off the step. The words are WebKit's own
/// (Source/WebCore/platform/LocalizedStrings.cpp), what an iPhone shows the website's user, and so have
/// no full stop.
///
/// What is typed is read as Safari reads it for the page's `lang="en"` (`fromVisible`), then as a number
/// (`isNumber`). So, as on the website, white space around the number, a leading "+" and a point at the
/// end are dropped: " +150. " is 150.
///
/// Two things differ from Safari, on purpose. Nothing typed is `.empty`, where Safari says "Fill out this
/// field": the app puts the cursor in the field, as it does for every required one. And a lone comma is
/// the decimal point, as in every number the app reads (`MealDraft.number`): the decimal keyboard types
/// one in a region that writes decimals so. In the app "181,6" is 181.6, and "1,500" is 1.5, which is too
/// small for a weight.
///
/// On the website the comma goes another way. Since WebKit's commit 6c84234e57 (2025-08-13),
/// `NumberInputType::handleBeforeTextInsertedEvent` drops a comma typed or pasted into a number field
/// whose language, like the page's "en", writes decimals with a point. So there "181,6" becomes 1816
/// ("Value must be less than or equal to 1500"), and "1,500" becomes 1500, which is sent. A WebKit without
/// that commit keeps the comma, and the text is then no number ("Enter a number"). Which iOS release first
/// carries the commit is unverified.
///
/// WebKit's files were read at its main on 2026-12-09: InputType.cpp, NumberInputType.cpp, StepRange.cpp,
/// LocalizedStrings.cpp, html/parser/HTMLParserIdioms.cpp, platform/text/PlatformLocale.cpp and
/// platform/text/cocoa/LocaleCocoa.mm.
public struct NumberField: Equatable, Sendable {
    public let minimum: Double
    public let maximum: Double
    /// The step, counted from `minimum`, the page's `min`, which is WebKit's step base.
    public let step: Double

    public init(minimum: Double, maximum: Double, step: Double) {
        self.minimum = minimum
        self.maximum = maximum
        self.step = step
    }

    /// A weight in pounds: the Weight screen's top row (`logRow`) and a size's "Weight then (lb)"
    /// (`sizeEntry`), `min="20" max="1500" step="0.1"`. The server takes 20 to 1500.
    public static let weight = NumberField(minimum: 20, maximum: 1500, step: 0.1)
    /// "Pants waist (in)" in `SIZE_CARDS.waist`: `min="20" max="100" step="0.5"`. The server takes 20 to
    /// 100 (`waist_in` in PUT /api/waist).
    public static let waist = NumberField(minimum: 20, maximum: 100, step: 0.5)

    /// What Save does with what the field holds: `.empty`, `.refused` in WebKit's words, or `.send` the
    /// number.
    public func check(_ typed: String) -> WeighInRow.Check {
        var text = typed
        let commas = text.utf8.filter { $0 == JS.ascii(",") }.count
        if commas == 1, !text.contains(".") { text = text.replacingOccurrences(of: ",", with: ".") }
        let standard = Self.fromVisible(text)
        if standard.isEmpty { return .empty }
        guard Self.isNumber(standard) else { return .refused(Self.notANumber) }
        let value = JS.number(standard)
        guard value.isFinite else { return .refused(Self.notANumber) }
        if value < minimum { return .refused(tooSmall) }
        if value > maximum { return .refused(tooBig) }
        if offTheStep(value) { return .refused(Self.offStep) }
        // `parseToDoubleForNumberType` gives +0 for -0; no value in either field's range is either.
        return .send(value)
    }

    /// What the field holds as typed, made standard as Safari makes it: `NumberInputType::
    /// convertFromVisibleValue`, then `Locale::convertFromLocalizedNumber` for English (no prefix or
    /// suffix but "-", the digits 0 to 9, "." the decimal point and "," the group separator).
    /// - Text with an "e" or "E" is left as it is: WebKit does not localize scientific notation, so it is
    ///   neither trimmed nor stripped of a "+".
    /// - Otherwise space, tab and the line breaks (`deprecatedIsSpaceOrNewline`) are trimmed from both ends;
    ///   a leading "-" is kept as the sign, or else a leading "+" is dropped when something follows it;
    ///   then any character but a digit or "." gives back the trimmed text, which is then no number; and a
    ///   "." at the end is dropped when something comes before it.
    static func fromVisible(_ visible: String) -> String {
        if visible.isEmpty { return visible }
        if visible.utf8.contains(where: { $0 == JS.ascii("e") || $0 == JS.ascii("E") }) { return visible }
        let units = Array(visible.utf16)
        let isSpace = { (u: UInt16) -> Bool in u == 0x20 || (0x09...0x0D).contains(u) }
        guard let first = units.firstIndex(where: { !isSpace($0) }),
              let last = units.lastIndex(where: { !isSpace($0) }) else { return "" }
        let input = Array(units[first...last])
        let trimmed = String(decoding: input, as: UTF16.self)
        var start = 0
        let negative = input[0] == UInt16(JS.ascii("-"))
        if negative {
            start = 1
        } else if input.count >= 2, input[0] == UInt16(JS.ascii("+")) {
            start = 1
        }
        var standard: [UInt16] = negative ? [UInt16(JS.ascii("-"))] : []
        for unit in input[start...] {
            let isDigit = unit < 0x80 && JS.isDigit(UInt8(unit))
            guard isDigit || unit == UInt16(JS.ascii(".")) else { return trimmed }
            standard.append(unit)
        }
        if standard.count >= 2, standard.last == UInt16(JS.ascii(".")) { standard.removeLast() }
        return String(decoding: standard, as: UTF16.self)
    }

    /// WebKit's `validationMessageBadInputForNumberText`.
    public static let notANumber = "Enter a number"
    /// `validationMessageRangeUnderflowText` with the field's `min`, as WebKit writes a number (no
    /// grouping): "Value must be greater than or equal to 20".
    public var tooSmall: String { "Value must be greater than or equal to \(JS.string(minimum))" }
    /// `validationMessageRangeOverflowText` with the field's `max`.
    public var tooBig: String { "Value must be less than or equal to \(JS.string(maximum))" }
    /// `validationMessageStepMismatchText`.
    public static let offStep = "Enter a valid value"

    /// What WebKit's number field takes as a number once `fromVisible` has made it standard
    /// (`parseToDoubleForNumberType` in Source/WebCore/html/parser/HTMLParserIdioms.cpp): a minus or not,
    /// digits with a point among or after them or a point and digits, and an exponent; never ending in a
    /// point. No plus sign, no white space, no hex, no "Infinity".
    static func isNumber(_ text: String) -> Bool {
        if text.utf8.last == JS.ascii(".") { return false }
        let b = Array(text.utf8)
        var i = 0
        if i < b.count, b[i] == JS.ascii("-") { i += 1 }
        let wholeStart = i
        while i < b.count, JS.isDigit(b[i]) { i += 1 }
        let whole = i - wholeStart
        var fraction = 0
        if i < b.count, b[i] == JS.ascii(".") {
            i += 1
            let fractionStart = i
            while i < b.count, JS.isDigit(b[i]) { i += 1 }
            fraction = i - fractionStart
        }
        if whole == 0 && fraction == 0 { return false }
        if i < b.count, b[i] == JS.ascii("e") || b[i] == JS.ascii("E") {
            i += 1
            if i < b.count, b[i] == JS.ascii("+") || b[i] == JS.ascii("-") { i += 1 }
            let exponentStart = i
            while i < b.count, JS.isDigit(b[i]) { i += 1 }
            if i == exponentStart { return false }
        }
        return i == b.count
    }

    /// `StepRange::stepMismatch` for the field's step from the base, its `min`: the distance from the
    /// base is not a whole number of steps, give or take WebKit's allowance of a step over 2^24. WebKit
    /// works in decimal; a Double's error for a value up to 1500 is under 1e-12, far inside the allowance,
    /// so the answer is the same.
    func offTheStep(_ value: Double) -> Bool {
        let distance = abs(value - minimum)
        let remainder = abs(distance - step * (distance / step).rounded())
        let allowance = step / Double(1 << 24)
        return allowance < remainder && remainder < step - allowance
    }
}

/// The weigh-in log (`weighInLog` in public/app.js): every weigh-in behind one row, "All 21 weigh-ins",
/// each with Change and Delete.
public enum WeighInLog {
    /// The row's last word: `n === 1 ? "weigh-in" : "weigh-ins"`. The count before it is written by the
    /// app, as the page writes it with `toLocaleString`.
    public static func noun(_ count: Int) -> String { count == 1 ? "weigh-in" : "weigh-ins" }

    /// Said at the top of the open log when the server sent fewer than there are (it sends the newest
    /// 365): "The newest 365 are shown."; nil when all are shown.
    public static func newestShown(shown: Int, total: Int) -> String? {
        total > shown ? "The newest \(shown) are shown." : nil
    }

    /// The small line under an entry's day: "avg 185.6".
    public static func average(_ weighIn: WeighIn) -> String { "avg \(JS.string(weighIn.avgLb))" }

    /// The entry's weight: "185.3 lb".
    public static func weight(_ weighIn: WeighIn) -> String { "\(JS.string(weighIn.weightLb)) lb" }

    /// What VoiceOver says of an entry's two buttons, the page's `aria-label`s.
    public static func changeLabel(_ weighIn: WeighIn) -> String { "Change the weight for \(weighIn.day)" }
    public static func deleteLabel(_ weighIn: WeighIn) -> String { "Delete weight for \(weighIn.day)" }

    /// The title of the question Delete asks first, which the website does not ask: the weigh-in named by
    /// its day as the entry writes it (`day`, such as "Yesterday") and its weight, "Delete the weigh-in for
    /// Yesterday, 185.3 lb?". The question can cover the entry it is about, so it names it.
    public static func deleteQuestion(_ weighIn: WeighIn, day: String) -> String {
        "Delete the weigh-in for \(day), \(weight(weighIn))?"
    }
}

/// The chart of weigh-ins (`weightChart` in public/app.js): up to three lines in a box 300 wide and 120
/// high, 8 in from each edge: each weigh-in, the 7-day average, and the plan's goal line. Across, the
/// day (local midnight in the phone's zone, as the page's `parseDay` gives it, so a day with a change of
/// clocks is an hour longer or shorter); up, the weight, from the lowest point of any line at the foot to
/// the highest at the top. The page stretches the box to the card's width; the app does the same.
public struct WeightChart: Equatable, Sendable {
    public static let width = 300.0
    public static let height = 120.0
    public static let pad = 8.0

    /// The three lines, in the order they are drawn: `.raw`, `.avg`, `.goal`.
    public enum Kind: String, Hashable, Sendable {
        case raw, avg, goal
    }

    /// A point in the 300 by 120 box, from its top left.
    public struct Point: Equatable, Sendable {
        public let x: Double
        public let y: Double
    }

    public struct Line: Equatable, Sendable {
        public let kind: Kind
        /// Its name in the legend.
        public let label: String
        public let points: [Point]
    }

    /// Only the lines with two points or more, so the legend names only what is drawn.
    public let lines: [Line]
    /// The lowest and highest weight of any point.
    public let low: Double
    public let high: Double
    /// How many weigh-ins are drawn.
    public let entries: Int

    /// The chart's `aria-label`, what VoiceOver says of it: "Weight from 184.8 to 188.4 pounds over 12
    /// entries".
    public var spoken: String {
        "Weight from \(JS.string(low)) to \(JS.string(high)) pounds over \(entries) entries"
    }

    /// Under the chart, left: "Low 184.8 lb".
    public var lowText: String { "Low \(JS.string(low)) lb" }
    /// Under the chart, right: "High 188.4 lb".
    public var highText: String { "High \(JS.string(high)) lb" }

    /// Nil with fewer than two weigh-ins, as the page draws no chart then. `weights` are the server's,
    /// newest first; `summary` adds today's point on the goal line when today is after the last weigh-in.
    public init?(weights: [WeighIn], summary: WeightSummary?, in timeZone: TimeZone = .current) {
        let points = Array(weights.reversed()) // oldest first
        guard points.count >= 2 else { return nil }
        var goal = points.compactMap { p in p.goalLb.map { (day: p.day, v: $0) } }
        if let summary, let goalLb = summary.goalLb, let last = points.last, WeighInRow.isAfter(summary.day, last.day) {
            goal.append((day: summary.day, v: goalLb))
        }
        let raw: [(day: String, v: Double)] = points.map { (day: $0.day, v: $0.weightLb) }
        let avg: [(day: String, v: Double)] = points.map { (day: $0.day, v: $0.avgLb) }
        let every: [(Kind, String, [(day: String, v: Double)])] = [
            (Kind.raw, "Each weigh-in", raw),
            (Kind.avg, "7-day average", avg),
            (Kind.goal, "Goal", goal),
        ]
        let series = every.filter { $0.2.count > 1 }

        let all = series.flatMap { $0.2 }
        let time = { (day: String) -> Double in
            guard let t = JSDate.parseDay(day, timeZone) else { return .nan }
            return Double(t)
        }
        let times = all.map { time($0.day) }
        let t0 = Self.jsMin(times)
        let span = Self.orOne(Self.jsMax(times) - t0)
        let lo = Self.jsMin(all.map { $0.v })
        let hi = Self.jsMax(all.map { $0.v })
        let range = Self.orOne(hi - lo)
        let (w, h, pad) = (Self.width, Self.height, Self.pad)
        lines = series.map { entry in
            let (kind, label, line) = entry
            let points = line.map { p in
                Point(
                    x: pad + ((time(p.day) - t0) / span) * (w - 2 * pad),
                    y: pad + (1 - (p.v - lo) / range) * (h - 2 * pad)
                )
            }
            return Line(kind: kind, label: label, points: points)
        }
        low = lo
        high = hi
        entries = points.count
    }

    /// `Math.min(...values)`: NaN if any is NaN.
    static func jsMin(_ values: [Double]) -> Double {
        values.contains(where: \.isNaN) ? .nan : values.min() ?? .infinity
    }

    /// `Math.max(...values)`: NaN if any is NaN.
    static func jsMax(_ values: [Double]) -> Double {
        values.contains(where: \.isNaN) ? .nan : values.max() ?? -.infinity
    }

    /// `x || 1`: 1 for 0 and for NaN.
    static func orOne(_ x: Double) -> Double {
        x == 0 || x.isNaN ? 1 : x
    }
}
