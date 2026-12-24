/// The Weight screen's lead card (`leadCard` and `averageSentence` in public/app.js), with its words.
/// Losing or reached: what is left (or "Goal reached"), the bar, and one sentence about the 7-day
/// average. No goal weight, or gaining: the average is the big number, so the sentences under it do not
/// say it again.
public struct RoadLead: Equatable, Sendable {
    /// The card's big line.
    public enum Big: Equatable, Sendable {
        /// "33.8" and, smaller, " lb to go".
        case toGo(String)
        /// "Goal reached".
        case reached
        /// "198.2" and, smaller, " lb"; under it, "Your 7-day average".
        case average(String)
    }

    public let big: Big
    /// The bar from the start to the goal weight, when the server sent one for a road losing or reached.
    public let bar: RoadBar?
    /// The sentences under the big line, in order.
    public let lines: [String]
    /// "Set a goal weight" is offered: there is none.
    public let offersGoalWeight: Bool
    /// The button offered: it opens Settings on the plan, at the goal weight (`openGoalWeight`).
    public static let setGoalWeight = "Set a goal weight"

    public static let unitToGo = " lb to go"
    public static let unit = " lb"
    public static let reachedWords = "Goal reached"
    public static let averageLabel = "Your 7-day average"

    public init(road: Road, summary: WeightSummary) {
        if road.state == .losing || road.state == .reached {
            big = road.state == .losing ? .toGo(Self.number(road.toGoLb)) : .reached
            bar = RoadBar(road: road)
            lines = [Self.averageSentence(summary)]
            offersGoalWeight = false
            return
        }
        big = .average(JS.string(road.avgLb))
        bar = nil
        var said: [String] = []
        if road.state == .gaining, let goal = road.goalLb {
            said.append(road.avgLb >= goal
                ? "You have reached your goal weight of \(JS.string(goal)) lb."
                : "Your goal weight is \(JS.string(goal)) lb, \(JS.string(Numbers.round1(goal - road.avgLb))) lb above your average.")
        }
        if let lost = summary.lostLb, let start = summary.startLb, let days = summary.days, days > 0 {
            said.append("\(lost >= 0 ? "Down" : "Up") \(JS.string(abs(lost))) lb from \(JS.string(start)) lb in \(days) \(days == 1 ? "day" : "days").")
        }
        lines = said
        offersGoalWeight = road.state == .noGoal
    }

    /// `averageSentence(s)`: "Your 7-day average is 247.8 lb, 15.2 lb above today's goal of 232.6 lb."
    /// Today's goal is the goal line's weight today.
    public static func averageSentence(_ summary: WeightSummary) -> String {
        let average = JS.string(summary.avgLb)
        guard let goal = summary.goalLb else { return "Your 7-day average is \(average) lb." }
        let gap = Numbers.round1(summary.avgLb - goal)
        if gap == 0 { return "Your 7-day average is \(average) lb, right on today's goal." }
        return "Your 7-day average is \(average) lb, \(JS.string(abs(gap))) lb \(gap > 0 ? "above" : "under") today's goal of \(JS.string(goal)) lb."
    }

    /// A number the page writes into a sentence with `String(x)` or a template: "null" for none.
    static func number(_ x: Double?) -> String {
        x.map { JS.string($0) } ?? "null"
    }
}

/// The bar from the start weight to the goal weight (`roadBar` in public/app.js): filled to the 7-day
/// average, a tick at each 10 lb mark and size between the two, the next milestone's weight over its
/// tick, and "Start 268 lb" and "Goal 214 lb" under its two ends.
public struct RoadBar: Equatable, Sendable {
    /// How far along the bar is filled, from 0 to 1.
    public let filled: Double
    public let ticks: [Tick]
    /// The next milestone's weight, written over its tick; nil when no tick is next.
    public let nextLabel: NextLabel?
    public let startText: String
    public let goalText: String
    /// The bar's `aria-label`, what VoiceOver says of it.
    public let spoken: String

    public struct Tick: Equatable, Sendable {
        /// How far along the bar it stands, from 0 to 1.
        public let at: Double
        public let reached: Bool
        public let next: Bool
    }

    public struct NextLabel: Equatable, Sendable {
        public let text: String
        public let at: Double
        public let anchor: Anchor
    }

    /// Which part of the label stands at its tick: its middle, or near an end of the bar its own end, so
    /// it does not run off the card (`.ticklabel`, `.atstart` and `.atend` in public/style.css).
    public enum Anchor: Equatable, Sendable {
        case start, middle, end
    }

    /// Nil when the server sent no bar.
    public init?(road: Road) {
        guard let bar = road.bar else { return nil }
        filled = Self.fraction(bar.at)
        ticks = bar.ticks.map { Tick(at: Self.fraction($0.at), reached: $0.reached, next: $0.next) }
        let next = bar.ticks.first { $0.next }
        nextLabel = next.map {
            NextLabel(
                text: "\(JS.string($0.weightLb)) lb",
                at: Self.fraction($0.at),
                anchor: $0.at < 0.15 ? .start : $0.at > 0.85 ? .end : .middle
            )
        }
        startText = "Start \(RoadLead.number(road.startLb)) lb"
        goalText = "Goal \(RoadLead.number(road.goalLb)) lb"
        spoken = "From \(RoadLead.number(road.startLb)) lb at the start to your goal of \(RoadLead.number(road.goalLb)) lb. "
            + "Your 7-day average is \(JS.string(road.avgLb)) lb"
            + (next.map { ", and the next milestone is \(JS.string($0.weightLb)) lb." } ?? ".")
    }

    /// `pct(at)`: the page writes a place as a percentage to two decimal places; here the same as a
    /// fraction, held to the bar.
    static func fraction(_ at: Double) -> Double {
        let percent = Numbers.round2(at * 100)
        if percent.isNaN { return 0 }
        return max(0, min(100, percent)) / 100
    }
}

/// "What comes next" (`roadCard` and `roadRow` in public/app.js): the rows passed, folded into one line;
/// now; the first four ahead, with "Show all" for the rest; the goal weight last; and the notes under
/// them. Its head has Edit (`RoadEditor`), whatever the road.
public struct RoadCard: Equatable, Sendable {
    public static let title = "What comes next"
    /// Said in the card when there is no road: nothing has been logged.
    public static let empty = "Log your weight above, and your milestones show here."
    /// Said in the card in place of a road this version of the app cannot read
    /// (`WeightsAnswer.roadUnreadable`): the app's own words, since the page reads any road its server
    /// sends.
    public static let unreadable = "This version of the app cannot show your road. Update the app to see it."
    /// `ROAD_SHOWN`: rows ahead shown before "Show all" (Josh, 2026-12-06).
    public static let shown = 4

    /// Reached or gone by, in the order they were.
    public let passed: [Road.Row]
    /// Today's 7-day average.
    public let now: [Road.Row]
    /// Not passed, and neither now nor the goal weight.
    public let ahead: [Road.Row]
    public let goal: Road.Row?
    /// The line the passed rows fold into, "✓ 3 milestones reached, 1 date passed"; nil with none passed.
    public let fold: String?
    /// The small notes under the rows, in order.
    public let notes: [String]

    /// `WEIGHT_KINDS`: the rows that are a weight to reach.
    static let weightKinds: Set<Road.Row.Kind> = [.mark, .waist, .shirt, .goal]

    /// The card for an answer's road; nil when there is none, or none this version can read.
    public init?(answer: WeightsAnswer) {
        guard let road = answer.road else { return nil }
        self.init(road: road, nothingAdded: RoadEditor.nothingAdded(answer))
    }

    /// `nothingAdded`: no special date and no size behind Edit, so the last note says where they are added
    /// (`RoadEditor.nothingAdded`).
    public init(road: Road, nothingAdded: Bool) {
        let rows = road.rows
        passed = rows.filter { $0.passed }
        now = rows.filter { $0.kind == .now }
        ahead = rows.filter { !$0.passed && $0.kind != .now && $0.kind != .goal }
        goal = rows.first { $0.kind == .goal }

        let reached = passed.filter { Self.weightKinds.contains($0.kind) }.count
        let gone = passed.filter { $0.kind == .date }.count
        var words: [String] = []
        if reached > 0 { words.append("\(reached) \(reached == 1 ? "milestone" : "milestones") reached") }
        if gone > 0 { words.append("\(gone) \(gone == 1 ? "date" : "dates") passed") }
        fold = passed.isEmpty ? nil : "✓ \(words.isEmpty ? "Where you started" : words.joined(separator: ", "))"

        var said: [String] = []
        // Weights with no day: there is no goal line falling to read days from.
        let undated = rows.contains { !$0.passed && Self.weightKinds.contains($0.kind) && !$0.reached && Self.isMissing($0.day) }
        if undated, road.state != .gaining {
            said.append(road.state == .noGoal
                ? "Set a goal weight to see when you should reach each one."
                : "Choose a weekly pace above zero in Settings to see dates.")
        }
        var assumes: [String] = []
        if rows.contains(where: { $0.kind == .waist }) { assumes.append(SizeKind.waist.assumes) }
        if rows.contains(where: { $0.kind == .shirt }) { assumes.append(SizeKind.shirt.assumes) }
        if !assumes.isEmpty {
            let sizesDated = rows.contains { ($0.kind == .waist || $0.kind == .shirt) && !$0.reached && !Self.isMissing($0.day) }
            said.append("Sizes are an estimate. They assume \(assumes.joined(separator: ", and "))\(sizesDated ? ", and that you follow your goal line" : "").")
        }
        if nothingAdded { said.append(RoadEditor.note) }
        notes = said
    }

    /// The rows ahead that are shown: the first four, or all of them once "Show all" is tapped.
    public func aheadShown(allOpen: Bool) -> [Road.Row] {
        allOpen ? ahead : Array(ahead.prefix(Self.shown))
    }

    /// "Show all (6 more)", or "Show fewer" once all are shown; nil with four ahead or fewer.
    public func showAll(allOpen: Bool) -> String? {
        guard ahead.count > Self.shown else { return nil }
        return allOpen ? "Show fewer" : "Show all (\(ahead.count - Self.shown) more)"
    }

    /// What one row says.
    public struct RowWords: Equatable, Sendable {
        /// "Next ", in the brand colour before the thing, on the row that is the short-term goal.
        public let next: String?
        /// The thing: "Start", "Now", "240 lb", "Pants size 44", "Shirt size L", a date's name, "Goal weight".
        public let thing: String
        /// Its weight at the line's end, "247.5 lb"; nil for a 10 lb mark, whose weight is the thing, and
        /// for a date with no weight.
        public let weight: String?
        /// Under them, its day: "Reached Thu, Oct 1"; nil when there is nothing to say.
        public let when: String?
    }

    /// `roadRow(r, today)`. `written` writes a day for people, a short weekday, month and day ("Thu, Dec
    /// 25"), with the year too when its second argument is true: the app's part, since a phone and Linux
    /// write a date differently. A name is text, never markup.
    public static func words(_ row: Road.Row, today: String, written: (_ day: String, _ withYear: Bool) -> String) -> RowWords {
        let thing: String
        switch row.kind {
        case .start: thing = "Start"
        case .now: thing = "Now"
        case .mark: thing = "\(RoadLead.number(row.weightLb)) lb"
        case .waist: thing = "Pants size \(RoadLead.number(row.waistIn))"
        case .shirt: thing = "Shirt size \(row.size ?? "")"
        case .date: thing = row.name ?? ""
        case .goal: thing = "Goal weight"
        }
        let weight: String? = row.kind == .mark ? nil : row.weightLb.map { "\(JS.string($0)) lb" }

        let day = isMissing(row.day) ? nil : row.day
        var when = day.map { written($0, showsYear($0, today: today)) } ?? ""
        if row.kind == .now {
            when = "Today, your 7-day average"
        } else if row.kind == .start {
            when = "Started \(when)"
        } else if row.kind == .date {
            when = "\(day == today ? "Today" : when)\(row.yearly ? ", every year" : "")"
        } else if row.reached {
            when = day == nil ? "Reached" : "Reached \(when)"
        } else if let day, WeighInRow.isAfter(today, day) {
            // Ahead of the person but behind the goal line: the line got there on a day already gone.
            when = "Was due \(when)"
        }
        return RowWords(next: row.next ? "Next " : nil, thing: thing, weight: weight, when: when.isEmpty ? nil : when)
    }

    /// `roadDay`: a day is written with its year when it is not in the year of `today`.
    public static func showsYear(_ day: String, today: String) -> Bool {
        Array(day.utf16.prefix(4)) != Array(today.utf16.prefix(4))
    }

    /// A day JavaScript takes as none: missing or empty.
    static func isMissing(_ day: String?) -> Bool {
        day?.isEmpty ?? true
    }
}
