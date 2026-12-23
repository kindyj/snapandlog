import Foundation

/// The editor behind the road's Edit (`editPanel` in public/app.js), "Your dates and sizes": the special
/// dates, each with Change and Remove, "Add a date" and its form; then the waist and shirt sizes the
/// road's size rows hang off. Its words, and which note the road's card adds about it.
public enum RoadEditor {
    /// The button in the road card's head, and what VoiceOver says of it (its `aria-label`).
    public static let edit = "Edit"
    public static let editSpoken = "Edit your special dates and sizes"
    public static let title = "Your dates and sizes"
    public static let done = "Done"
    public static let datesHeading = "Special dates"
    /// Said under "Special dates" while there are none.
    public static let noDates = "A holiday, a trip, a birthday. Each shows on your road with the weight your goal line has that day."
    public static let addDate = "Add a date"
    public static let sizesHeading = "Sizes"
    /// The road's last note while nothing has been added behind Edit (`roadCard`).
    public static let note = "Add your own dates, such as a holiday or a trip, and your clothing sizes, with Edit."

    /// No special date, no waist size and no shirt size: the road's card ends with `note`.
    public static func nothingAdded(_ answer: WeightsAnswer) -> Bool {
        answer.specialDates.isEmpty && answer.waist == nil && answer.shirt == nil
    }

    /// The dates listed, in the server's order: every one but the one whose form is open (`df?.id ===
    /// d.id ? null : dateEntry(d)`), which the form, after the list, stands in for.
    public static func listed(_ dates: [SpecialDate], changing id: Int?) -> [SpecialDate] {
        dates.filter { $0.id != id }
    }
}

// MARK: - Special dates

/// The form for a special date (`dateFormView` and `state.dateForm` in public/app.js): the holidays to
/// pick from (a new date only), a name, a day, and "Repeats every year". What the page's browser checks
/// before the page sends anything is checked here, in the same order (`check`).
public struct SpecialDateForm: Equatable, Sendable {
    /// The date being changed; nil for a new one.
    public let id: Int?
    /// As typed, kept to `nameMax` (`limited`).
    public var name: String
    /// "YYYY-MM-DD", or "" until a day is picked, as the page's empty date field.
    public var day: String
    public var yearly: Bool
    /// The server's refusal of the last save, said in the form (`df.error`).
    public var error: String?
    /// The form without its refusal: what a sentence for an empty field watches, so that dropping the
    /// refusal is not taken for typing.
    public var typed: Self {
        var form = self
        form.error = nil
        return form
    }

    /// "Add a date": `{ id: null, name: "", day: "", yearly: false, error: "" }`.
    public init() {
        id = nil
        name = ""
        day = ""
        yearly = false
    }

    /// Change: the date as the server sent it.
    public init(changing date: SpecialDate) {
        id = date.id
        name = date.name
        day = date.day
        yearly = date.yearly
    }

    /// A holiday picked: it only fills the form (`Object.assign(df, { name, day, yearly, error: "" })`).
    public mutating func pick(_ holiday: HolidaySuggestion) {
        name = holiday.name
        day = holiday.day
        yearly = holiday.yearly
        error = nil
    }

    public var title: String { id == nil ? "Add a date" : "Change this date" }
    public var saveTitle: String { id == nil ? "Save date" : "Save changes" }

    /// The words around the fields.
    public static let pickHint = "Pick a holiday, or type your own below."
    public static let nameLabel = "Name"
    public static let namePlaceholder = "e.g. Beach trip"
    public static let dayLabel = "Day"
    public static let yearlyLabel = "Repeats every year"
    public static let help = "A trip that lasts days: give its first day. A birthday or holiday: tick “Repeats every year”."
    public static let cancel = "Cancel"
    /// What the day says before one is picked: the app's own words, where the page's empty date field
    /// shows the browser's.
    public static let noDay = "Choose a day"

    /// `DATE_NAME_CHARS`, the server's `specialDateChars` (60), counted in UTF-16 units as JavaScript and
    /// the server count a string's length. The page's field is `maxlength="60"`.
    public static let nameMax = 60

    /// What the name field keeps of what is typed or pasted: at most `nameMax` UTF-16 units, cut at the end
    /// of a whole character, as `maxlength` stops a browser.
    public static func limited(_ name: String) -> String {
        var kept = name
        while kept.utf16.count > nameMax { kept.removeLast() }
        return kept
    }

    /// `dayMin(df)`: the first day the day field takes. A date that repeats may be a birthday with its
    /// real year, so from 1900; any other from 2000, as the server takes them.
    public var firstDay: String { yearly ? "1900-01-01" : "2000-01-01" }
    /// The day field's `max`.
    public static let lastDay = "2100-12-31"

    /// The holidays offered: the next four on or after `today`, none whose name the person already has
    /// (`holidaySuggestions(today, state.specialDates.map((d) => d.name))`); none when changing a date.
    public func suggestions(today: String, dates: [SpecialDate]) -> [HolidaySuggestion] {
        id == nil ? USHolidays.suggestions(today: today, taken: dates.map(\.name)) : []
    }

    public enum Field: Hashable, Sendable {
        case name, day
    }

    /// What Save does.
    public enum Check: Equatable, Sendable {
        /// A required field is empty: nothing is sent, and the app takes the person to it (the cursor to
        /// the name; the calendar opened for the day), as a browser does for the first empty `required`
        /// field and as the app does for every one.
        case missing(Field)
        /// Not sent, for this reason, said in the form.
        case refused(String)
        /// Sent as this body.
        case send(SpecialDateBody)
    }

    /// What is said when `check` answers `.missing(field)`.
    public static func words(missing field: Field) -> String {
        switch field {
        case .name: MissingField.name
        case .day: MissingField.dateDay
        }
    }

    /// What Safari checks of the page's form before `save` runs, field by field in the form's order: the
    /// name (`required`), then the day (`required`, `min` `dayMin(df)`, `max` 2100-12-31). A name of white
    /// space alone is not empty to a browser, so it is sent and the server refuses it in its words ("Give
    /// the date a name."). The day can be below its `min` only when "Repeats every year" is unticked after
    /// a day before 2000 was picked; WebKit then says "Value must be greater than or equal to 2000-01-01",
    /// the `min` as the field holds it (`InputType::validationMessage` serializes the step range's minimum,
    /// and `BaseDateAndTimeInputType::serialize` writes a date so; read at WebKit's main, 2026-12-09).
    public func check() -> Check {
        if name.isEmpty { return .missing(.name) }
        if day.isEmpty { return .missing(.day) }
        if WeighInRow.isAfter(firstDay, day) { return .refused("Value must be greater than or equal to \(firstDay)") }
        if WeighInRow.isAfter(day, Self.lastDay) { return .refused("Value must be less than or equal to \(Self.lastDay)") }
        return .send(SpecialDateBody(name: name, day: day, yearly: yearly))
    }
}

/// One special date in the editor (`dateEntry` in public/app.js): its name, its day, Change and Remove.
public enum SpecialDateEntry {
    /// The line under the name: "Dec 25, every year" for one that repeats (`monthDay`), else its day as the
    /// road writes it (`roadDay`), with the year when it is not today's. The app writes the dates:
    /// `written(day, withYear)` as the road's, and `monthDay(day)` the month and day of `day`, which is
    /// given in the year 2000 (`parseDay("2000" + day.slice(4))`), a leap year, so February 29 is a day.
    public static func when(
        _ date: SpecialDate, today: String, written: (_ day: String, _ withYear: Bool) -> String, monthDay: (_ day: String) -> String
    ) -> String {
        if date.yearly {
            return "\(monthDay("2000" + String(decoding: date.day.utf16.dropFirst(4), as: UTF16.self))), every year"
        }
        return written(date.day, RoadCard.showsYear(date.day, today: today))
    }

    /// What VoiceOver says of the two buttons, the page's `aria-label`s: "Change Christmas".
    public static func changeLabel(_ date: SpecialDate) -> String { "Change \(date.name)" }
    public static func removeLabel(_ date: SpecialDate) -> String { "Remove \(date.name)" }
}

/// One holiday offered when adding a date: a shortcut that only fills the form.
public struct HolidaySuggestion: Equatable, Sendable {
    public let name: String
    /// The next day it falls on, on or after today.
    public let day: String
    /// Tick "Repeats every year": only for one on the same date every year.
    public let yearly: Bool

    public init(name: String, day: String, yearly: Bool) {
        self.name = name
        self.day = day
        self.yearly = yearly
    }
}

/// The US holidays offered by "Add a date" (`US_HOLIDAYS`, `ymd`, `weekdayOf`, `nthWeekday`,
/// `lastWeekday`, `easter` and `holidaySuggestions` in public/app.js; Josh, 2026-12-06). Pure: they read
/// no clock, and are worked out from the day given, the phone's.
public enum USHolidays {
    /// One holiday: its name, the day it falls on in a year, and whether that is the same date every year.
    public struct Holiday: Sendable {
        public let name: String
        public let sameDate: Bool
        let rule: Rule

        public func day(in year: Int) -> String {
            switch rule {
            case .date(let month, let day): USHolidays.ymd(year, month, day)
            case .nth(let month, let weekday, let n): USHolidays.nthWeekday(year, month, weekday, n)
            case .last(let month, let weekday): USHolidays.lastWeekday(year, month, weekday)
            case .easter: USHolidays.easter(year)
            }
        }
    }

    enum Rule: Sendable {
        case date(month: Int, day: Int)
        /// The `n`th `weekday` (0 Sunday to 6 Saturday) of the month.
        case nth(month: Int, weekday: Int, n: Int)
        case last(month: Int, weekday: Int)
        case easter
    }

    /// `US_HOLIDAYS`, in its order.
    public static let all: [Holiday] = [
        Holiday(name: "New Year's Day", sameDate: true, rule: .date(month: 1, day: 1)),
        Holiday(name: "Martin Luther King Jr. Day", sameDate: false, rule: .nth(month: 1, weekday: 1, n: 3)), // the third Monday of January
        Holiday(name: "Valentine's Day", sameDate: true, rule: .date(month: 2, day: 14)),
        Holiday(name: "Presidents' Day", sameDate: false, rule: .nth(month: 2, weekday: 1, n: 3)), // the third Monday of February
        Holiday(name: "Easter", sameDate: false, rule: .easter),
        Holiday(name: "Mother's Day", sameDate: false, rule: .nth(month: 5, weekday: 0, n: 2)), // the second Sunday of May
        Holiday(name: "Memorial Day", sameDate: false, rule: .last(month: 5, weekday: 1)), // the last Monday of May
        Holiday(name: "Father's Day", sameDate: false, rule: .nth(month: 6, weekday: 0, n: 3)), // the third Sunday of June
        Holiday(name: "Independence Day", sameDate: true, rule: .date(month: 7, day: 4)),
        Holiday(name: "Labor Day", sameDate: false, rule: .nth(month: 9, weekday: 1, n: 1)), // the first Monday of September
        Holiday(name: "Halloween", sameDate: true, rule: .date(month: 10, day: 31)),
        Holiday(name: "Thanksgiving", sameDate: false, rule: .nth(month: 11, weekday: 4, n: 4)), // the fourth Thursday of November
        Holiday(name: "Christmas Day", sameDate: true, rule: .date(month: 12, day: 25)),
    ]

    /// `holidaySuggestions(today, taken, count)`: the next `count` holidays on or after `today`, soonest
    /// first, each with the day it falls on this year or next and whether to tick "Repeats every year". A
    /// name the person already has, case ignored (`toLowerCase`), is left out. Two on the same day keep
    /// `all`'s order, as JavaScript's sort, which is stable, keeps them. `today` is the phone's day; with
    /// no year in its first four characters nothing is offered.
    public static func suggestions(today: String, taken: [String] = [], count: Int = 4) -> [HolidaySuggestion] {
        guard let year = Int(String(decoding: today.utf16.prefix(4), as: UTF16.self)) else { return [] }
        let have = Set(taken.map { Array($0.lowercased().utf16) })
        let offered = all.enumerated()
            .filter { !have.contains(Array($0.element.name.lowercased().utf16)) }
            .map { entry -> (Int, HolidaySuggestion) in
                let holiday = entry.element
                let this = holiday.day(in: year)
                // Next year's is after today for any year from 1000 to 9998: its year is greater.
                let day = WeighInRow.isAfter(today, this) ? holiday.day(in: year + 1) : this
                return (entry.offset, HolidaySuggestion(name: holiday.name, day: day, yearly: holiday.sameDate))
            }
            .sorted { a, b in
                a.1.day == b.1.day ? a.0 < b.0 : a.1.day.utf16.lexicographicallyPrecedes(b.1.day.utf16)
            }
            .map(\.1)
        // `slice(0, count)`, a negative count counting back from the end.
        let kept = count < 0 ? max(0, offered.count + count) : min(count, offered.count)
        return Array(offered.prefix(kept))
    }

    /// `ymd(y, m, d)`: each part padded with zeros, the year to 4 and the others to 2, as `padStart` pads.
    static func ymd(_ y: Int, _ m: Int, _ d: Int) -> String {
        "\(padded(y, 4))-\(padded(m, 2))-\(padded(d, 2))"
    }

    private static func padded(_ n: Int, _ width: Int) -> String {
        let text = String(n)
        return String(repeating: "0", count: max(0, width - text.count)) + text
    }

    /// `weekdayOf(y, m, d)`: `new Date(Date.UTC(y, m - 1, d)).getUTCDay()`, 0 for Sunday. `Date.UTC`
    /// takes a year from 0 to 99 as 1900 to 1999, so this does too.
    static func weekdayOf(_ y: Int, _ m: Int, _ d: Int) -> Int {
        let days = daysFromEpoch(utcYear(y), m, d)
        return ((days % 7) + 7 + 4) % 7 // 1970-01-01 was a Thursday
    }

    /// `nthWeekday(y, m, weekday, n)`.
    static func nthWeekday(_ y: Int, _ m: Int, _ weekday: Int, _ n: Int) -> String {
        ymd(y, m, 1 + ((weekday - weekdayOf(y, m, 1) + 7) % 7) + 7 * (n - 1))
    }

    /// `lastWeekday(y, m, weekday)`: the last day of the month is `new Date(Date.UTC(y, m, 0))`, which
    /// takes a year from 0 to 99 as 1900 to 1999 too.
    static func lastWeekday(_ y: Int, _ m: Int, _ weekday: Int) -> String {
        let last = daysIn(utcYear(y), m)
        return ymd(y, m, last - ((weekdayOf(y, m, last) - weekday + 7) % 7))
    }

    /// `easter(y)`: Easter Sunday in the Gregorian calendar, by the anonymous algorithm (Meeus, Jones and
    /// Butcher), with JavaScript's `%` (the sign of the dividend, as Swift's) and `Math.floor`.
    static func easter(_ y: Int) -> String {
        let a = y % 19
        let b = floorDiv(y, 100)
        let c = y % 100
        let d = floorDiv(b, 4)
        let e = b % 4
        let f = floorDiv(b + 8, 25)
        let g = floorDiv(b - f + 1, 3)
        let hh = (19 * a + b - d - g + 15) % 30
        let i = floorDiv(c, 4)
        let k = c % 4
        let l = (32 + 2 * e + 2 * i - hh - k) % 7
        let m = floorDiv(a + 11 * hh + 22 * l, 451)
        let month = floorDiv(hh + l - 7 * m + 114, 31)
        return ymd(y, month, ((hh + l - 7 * m + 114) % 31) + 1)
    }

    private static func floorDiv(_ a: Int, _ b: Int) -> Int {
        let q = a / b
        return (a % b != 0 && (a < 0) != (b < 0)) ? q - 1 : q
    }

    private static func utcYear(_ y: Int) -> Int {
        (0...99).contains(y) ? 1900 + y : y
    }

    private static func isLeap(_ y: Int) -> Bool {
        (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
    }

    private static func daysIn(_ y: Int, _ m: Int) -> Int {
        switch m {
        case 2: isLeap(y) ? 29 : 28
        case 4, 6, 9, 11: 30
        default: 31
        }
    }

    /// Days from 1970-01-01 to the day, in the proleptic Gregorian calendar (Howard Hinnant's
    /// `days_from_civil`), as JavaScript's Date counts them.
    private static func daysFromEpoch(_ year: Int, _ month: Int, _ day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = floorDiv(y, 400)
        let yoe = y - era * 400
        let mp = (month + 9) % 12
        let doy = (153 * mp + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }
}

// MARK: - Sizes

/// The two size projections (`SIZE_CARDS` in public/app.js), which differ only in what a size is and the
/// words. Since #109 their sizes are rows of the road, and the pair each hangs off is set behind Edit.
public enum SizeKind: String, Hashable, Sendable, CaseIterable {
    case waist, shirt

    public var title: String {
        switch self {
        case .waist: "Pants"
        case .shirt: "Shirt"
        }
    }

    /// Said beside "Add your waist size" while none is given.
    public var intro: String {
        switch self {
        case .waist: "Give a waist size to see roughly when each smaller pants size should fit."
        case .shirt: "Give a shirt size to see roughly when each smaller shirt size should fit."
        }
    }

    public var add: String {
        switch self {
        case .waist: "Add your waist size"
        case .shirt: "Add your shirt size"
        }
    }

    /// The form's line under its title.
    public var hint: String {
        switch self {
        case .waist: "Enter the waist size on the pants that fit you, and what you weighed when they fitted."
        case .shirt: "Enter the shirt size that fits you, and what you weighed when it fitted."
        }
    }

    public var save: String {
        switch self {
        case .waist: "Save waist size"
        case .shirt: "Save shirt size"
        }
    }

    /// What the road's note says the sizes assume.
    public var assumes: String {
        switch self {
        case .waist: "your waist shrinks in step with your weight"
        case .shirt: "each shirt size is an equal step in weight, counting up from XXS"
        }
    }

    /// The size field's label: a number for the waist, a choice for the shirt.
    public var inputLabel: String {
        switch self {
        case .waist: "Pants waist (in)"
        case .shirt: "Shirt size"
        }
    }

    /// What VoiceOver says of the entry's two buttons, the page's `aria-label`s.
    public var changeLabel: String { "Change your \(rawValue) size" }
    public var removeLabel: String { "Remove your \(rawValue) size" }

    /// PUT and DELETE go here: `/api/${key}`.
    public var path: String { "/api/\(rawValue)" }

    /// The pair as the entry shows it, or nil when none is given (the entry then offers `add`).
    public func shown(in answer: WeightsAnswer) -> SizeShown? {
        switch self {
        case .waist:
            guard let p = answer.waist else { return nil }
            let now = p.nowIn.map { " About \(JS.string($0)) in now." } ?? ""
            return SizeShown(headline: "Pants size \(JS.string(p.waistIn)) at \(JS.string(p.weightLb)) lb.\(now)", noneSmaller: p.smallerSizes == 0)
        case .shirt:
            guard let p = answer.shirt else { return nil }
            return SizeShown(headline: "Shirt size \(p.size) at \(JS.string(p.weightLb)) lb.", noneSmaller: p.smallerSizes == 0)
        }
    }
}

/// A size as its entry shows it: `card.headline(p)`, and whether "No smaller size comes before your goal
/// weight." is said under it.
public struct SizeShown: Equatable, Sendable {
    public let headline: String
    public let noneSmaller: Bool

    public static let noneSmallerWords = "No smaller size comes before your goal weight."
}

/// The form for a size and the weight it fitted at (`sizeEntry` with `state.waistForm` or
/// `state.shirtForm` open). The waist is a number field (`min="20" max="100" step="0.5"`), the shirt a
/// choice of `shirtSizes`; the weight is a number field like the top row's.
public struct SizeForm: Equatable, Sendable {
    public let kind: SizeKind
    /// The waist as typed, or the shirt size chosen ("" for "Choose").
    public var size: String
    /// The weight as typed.
    public var weight: String
    /// The server's refusal of the last save, said in the form (`form.error`).
    public var error: String?
    /// The form without its refusal: what a sentence for an empty field watches, so that dropping the
    /// refusal is not taken for typing.
    public var typed: Self {
        var form = self
        form.error = nil
        return form
    }

    /// `open()`: the pair given, or for a new one no size and the 7-day average as the weight
    /// (`String(p ? p.weight_lb : state.weightSummary?.avg_lb ?? "")`).
    public init(kind: SizeKind, answer: WeightsAnswer) {
        self.kind = kind
        var givenSize: String?
        var givenWeight: Double?
        switch kind {
        case .waist:
            givenSize = answer.waist.map { JS.string($0.waistIn) }
            givenWeight = answer.waist?.weightLb
        case .shirt:
            givenSize = answer.shirt?.size
            givenWeight = answer.shirt?.weightLb
        }
        size = givenSize ?? ""
        weight = (givenWeight ?? answer.summary?.avgLb).map { JS.string($0) } ?? ""
    }

    /// `SHIRT_SIZES`, the shirt field's choices after "Choose".
    public static let shirtSizes = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"]
    /// The shirt field's first choice, which is no size.
    public static let choose = "Choose"
    public static let weightLabel = "Weight then (lb)"
    public static let cancel = "Cancel"
    /// WebKit's `validationMessageValueMissingForSelectText`: what Safari says of a required `<select>`
    /// left on its empty choice (Source/WebCore/platform/LocalizedStrings.cpp, read at WebKit's main on
    /// 2026-12-09).
    public static let selectMissing = "Select an item in the list"

    public enum Field: Hashable, Sendable {
        case size, weight
    }

    /// What Save does.
    public enum Check: Equatable, Sendable {
        /// Nothing typed in a number field: nothing is sent, and the cursor goes to it.
        case missing(Field)
        /// Not sent, for this reason, said in the form; the cursor goes to the field, if it takes one.
        case refused(String, Field)
        case send(SizeBody)
    }

    /// What is said when `check` answers `.missing(field)`: of the sizes only the waist can be missing,
    /// the shirt's choice being refused in Safari's words.
    public static func words(missing field: Field) -> String {
        switch field {
        case .size: MissingField.waist
        case .weight: MissingField.weightThen
        }
    }

    /// What Safari checks of the page's form before `save` runs, field by field: the size, then the
    /// weight, each as `NumberField` says, or for the shirt the required choice. The shirt's "Choose" has
    /// no cursor to take, so it is refused in WebKit's words, where a number left empty is `.missing`.
    public func check() -> Check {
        let size: Double?
        switch kind {
        case .waist:
            switch NumberField.waist.check(self.size) {
            case .empty: return .missing(.size)
            case .refused(let why): return .refused(why, .size)
            case .send(let value): size = value
            }
        case .shirt:
            if self.size.isEmpty { return .refused(Self.selectMissing, .size) }
            size = nil
        }
        let weightLb: Double
        switch NumberField.weight.check(weight) {
        case .empty: return .missing(.weight)
        case .refused(let why): return .refused(why, .weight)
        case .send(let value): weightLb = value
        }
        if let size { return .send(.waist(waistIn: size, weightLb: weightLb)) }
        return .send(.shirt(size: self.size, weightLb: weightLb))
    }
}

// MARK: - Refusals

/// What the editor does with a request that failed (the `catch` of each action in `dateFormView`,
/// `dateEntry` and `sizeEntry`).
public enum RoadEditRefusal: Equatable, Sendable {
    /// Say the server's words: in the form for a save, over the editor for a remove (`ui.editError`).
    case show(String)
    /// Answered 404, which only a special date's routes send: the date was removed meanwhile (in another
    /// tab or on another phone). A save's form closes, the words go over the editor, and the dates load
    /// again; a remove says them over the editor, as any of its refusals.
    case gone(String)
    /// Nothing: the session ended (the app is already showing sign-in), or the answer was thrown away
    /// (`err.stale || !state.user`, which the page throws on).
    case nothing

    public static func from(_ error: any Error) -> RoadEditRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        if let failure = error as? APIError {
            if failure.kind == .notSignedIn { return .nothing }
            if failure.status == 404 { return .gone(message) }
        }
        return .show(message)
    }

    /// The words, whichever way they are said; nil for `.nothing`.
    public var message: String? {
        switch self {
        case .show(let words), .gone(let words): words
        case .nothing: nil
        }
    }
}
