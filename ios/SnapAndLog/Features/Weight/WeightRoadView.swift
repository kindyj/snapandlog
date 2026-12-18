import SnapLogCore
import SwiftUI

/// The Weight screen's lead card: `leadCard` in public/app.js, drawn as `.lead` in public/style.css
/// draws it. `RoadLead` (core) has its words. Losing: what is left, the bar and one sentence about the
/// 7-day average; the goal weight reached: "Goal reached" in their place. With no goal weight, or one
/// above the start: the average, and under it what there is to say.
///
/// "Set a goal weight" is a button on the page that opens Settings at the goal weight. The app's Settings
/// has no calorie goal yet (#31's A9), so until then it is a line that sends the person to the website,
/// or, for an account that cannot sign in there (`onWebsite` false), says the app cannot set one yet.
struct RoadLeadCard: View {
    let lead: RoadLead
    /// The account can sign in on the website: it has a password or Google.
    let onWebsite: Bool
    /// `.big`: 52 px.
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52
    /// `.reachedbig`: 40 px.
    @ScaledMetric(relativeTo: .largeTitle) private var reachedSize: CGFloat = 40

    var body: some View {
        Card {
            switch lead.big {
            case .toGo(let pounds):
                big(pounds, RoadLead.unitToGo)
            case .reached:
                Text(RoadLead.reachedWords)
                    .font(.system(size: reachedSize, weight: .bold))
                    .foregroundStyle(Theme.brand)
                    .fixedSize(horizontal: false, vertical: true)
            case .average(let pounds):
                VStack(alignment: .leading, spacing: 0) {
                    big(pounds, RoadLead.unit)
                    Text(RoadLead.averageLabel)
                        .foregroundStyle(Theme.muted)
                }
            }
            if let bar = lead.bar {
                RoadBarView(bar: bar)
            }
            ForEach(lead.lines, id: \.self) { line in
                Text(line)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if lead.offersGoalWeight {
                // Two literals, so the first is read as Markdown and its address is a link.
                Group {
                    if onWebsite {
                        Text("Set a goal weight in Settings on the website, at [snapandlog.com](https://snapandlog.com).")
                    } else {
                        Text("The app cannot set a goal weight yet.")
                    }
                }
                .foregroundStyle(Theme.ink)
                .tint(Theme.brand)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("road-set-goal-weight")
            }
        }
    }

    /// `.big` and its `.unit`: the number large and bold, its unit after it smaller and muted.
    private func big(_ number: String, _ unit: String) -> some View {
        Text("\(Text(number).font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(unit).font(.title3).foregroundStyle(Theme.muted))")
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("road-big")
    }
}

/// The bar from the start weight to the goal weight: `roadBar` in public/app.js, drawn as `.roadbar` in
/// public/style.css draws it. Over the bar, the next milestone's weight at its tick; the bar, filled to
/// the 7-day average, with a tick at each 10 lb mark and size; under it, "Start 248 lb" and "Goal 198 lb".
/// VoiceOver reads it as one image with the page's `aria-label`.
struct RoadBarView: View {
    let bar: RoadBar
    /// `.ticklabels`: 24 px high, the label standing on its foot.
    @ScaledMetric(relativeTo: .callout) private var labelHeight: CGFloat = 24

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GeometryReader { space in
                if let label = bar.nextLabel {
                    Text(label.text)
                        .font(.callout.bold())
                        .foregroundStyle(Theme.ink)
                        .lineLimit(1)
                        .fixedSize()
                        // The frame puts the label's leading guide at its own leading edge, so this
                        // guide puts the label's start, middle or end at the tick.
                        .alignmentGuide(.leading) { size in
                            Self.anchored(label.anchor, size.width) - space.size.width * CGFloat(label.at)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                }
            }
            .frame(height: labelHeight)
            GeometryReader { space in
                ZStack(alignment: .leading) {
                    Theme.track
                    RoundedRectangle(cornerRadius: 7)
                        .fill(Theme.brand)
                        .frame(width: space.size.width * CGFloat(bar.filled))
                    ForEach(Array(bar.ticks.enumerated()), id: \.offset) { _, tick in
                        let look = Self.look(tick)
                        Rectangle()
                            .fill(look.color)
                            .opacity(look.opacity)
                            .frame(width: look.width)
                            .offset(x: space.size.width * CGFloat(tick.at) - look.width / 2)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 8))
            }
            .frame(height: 16)
            .padding(.top, 2)
            .padding(.bottom, 6)
            // `.barends`: at the two ends while both fit on a line, else one under the other.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    Text(bar.startText)
                    Spacer(minLength: 0)
                    Text(bar.goalText)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(bar.startText)
                    Text(bar.goalText)
                }
            }
            .font(.callout)
            .foregroundStyle(Theme.muted)
        }
        // The page's `role="img"` with its `aria-label`.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(bar.spoken)
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("road-bar")
    }

    /// How far from the label's leading edge the tick stands: `.atstart`, the default, `.atend`.
    private static func anchored(_ anchor: RoadBar.Anchor, _ width: CGFloat) -> CGFloat {
        switch anchor {
        case .start: 0
        case .middle: width / 2
        case .end: width
        }
    }

    /// `.roadtrack .tick` and its `.done` and `.next`: 2 wide and muted; reached, the brand's ink at 0.7;
    /// the next one 4 wide, in ink.
    private struct TickLook {
        let color: Color
        let opacity: Double
        let width: CGFloat
    }

    private static func look(_ tick: RoadBar.Tick) -> TickLook {
        if tick.next { return TickLook(color: Theme.ink, opacity: 1, width: 4) }
        if tick.reached { return TickLook(color: Theme.brandInk, opacity: 0.7, width: 2) }
        return TickLook(color: Theme.muted, opacity: 1, width: 2)
    }
}

/// "What comes next": `roadCard` and `roadRow` in public/app.js, drawn as `.road` in public/style.css
/// draws them. `RoadCard` (core) has the rows and their words. Its head has Edit, which puts the editor
/// behind it in the card's place (WeightEditorView.swift). The rows passed fold into one line; then now,
/// the first four ahead, "Show all" for the rest, the goal weight, and the notes, the last pointing at
/// Edit while nothing has been added there. With no road (nothing logged), one line says so; with a road
/// this version cannot read, another.
struct RoadCardView: View {
    /// The road's card; nil with no road, or none this version can read.
    let card: RoadCard?
    /// The server sent a road this version cannot read (`WeightsAnswer.roadUnreadable`).
    let unreadable: Bool
    /// The day the answer was asked for, which a row's day is written against.
    let today: String
    /// `ui.passedOpen` and `ui.allOpen`.
    @Binding var passedOpen: Bool
    @Binding var allOpen: Bool
    /// Edit.
    let edit: () -> Void

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 0) {
                // `.roadhead`: the title, and Edit at the end of its line.
                HStack(spacing: 8) {
                    Text(RoadCard.title)
                        .font(.title3.bold())
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    EntryButton(RoadEditor.edit, color: Theme.ink, action: edit)
                        .accessibilityLabel(RoadEditor.editSpoken)
                        .accessibilityIdentifier("road-edit")
                }
                .padding(.bottom, 4)
                if let card {
                    rows(card)
                } else {
                    Text(unreadable ? RoadCard.unreadable : RoadCard.empty)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 6)
                }
            }
        }
    }

    @ViewBuilder
    private func rows(_ card: RoadCard) -> some View {
        if let fold = card.fold {
            FoldButton(fold, open: passedOpen, line: true, identifier: "road-passed") { passedOpen.toggle() }
        }
        let listed = (passedOpen ? card.passed : []) + card.now + card.aheadShown(allOpen: allOpen)
        ForEach(Array(listed.enumerated()), id: \.offset) { index, row in
            RoadRowView(row: row, words: words(row), afterNext: index > 0 && listed[index - 1].next)
        }
        let showAll = card.showAll(allOpen: allOpen)
        if let showAll {
            Button { allOpen.toggle() } label: {
                Text(showAll)
                    .foregroundStyle(Theme.brand)
                    .padding(8)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.vertical, 2)
            .accessibilityIdentifier("road-show-all")
        }
        if let goal = card.goal {
            RoadRowView(row: goal, words: words(goal), afterNext: showAll == nil && listed.last?.next == true)
        }
        ForEach(card.notes, id: \.self) { note in
            Text(note)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
        }
    }

    private func words(_ row: Road.Row) -> RoadCard.RowWords {
        RoadCard.words(row, today: today) { day, withYear in Self.written(day, withYear) }
    }

    /// `roadDay`: "Thu, Dec 25", with the year when the road asks for it, as the phone writes a date. The
    /// editor writes a special date's day and a holiday's so too.
    nonisolated static func written(_ day: String, _ withYear: Bool) -> String {
        guard let date = Days.parseDay(day) else { return day }
        let style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
        return withYear ? date.formatted(style.year()) : date.formatted(style)
    }

    /// `monthDay`: a month and day alone, "Dec 25", as the phone writes them, for a date that repeats.
    /// `day` is given in the year 2000 (`SpecialDateEntry.when`).
    nonisolated static func monthDay(_ day: String) -> String {
        guard let date = Days.parseDay(day) else { return day }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }
}

/// `.roadrow`: the thing and its weight on one line, its day under them, under a line across the card.
/// A row passed is muted. The next row, the short-term goal, has no line: it stands on the brand colour
/// at 14% with a brand edge on its leading side, and the row after it has no line either.
private struct RoadRowView: View {
    let row: Road.Row
    let words: RoadCard.RowWords
    /// The row before this one is the next row.
    let afterNext: Bool

    var body: some View {
        VStack(spacing: 0) {
            if !row.next, !afterNext {
                Rectangle()
                    .fill(Theme.line)
                    .frame(height: 1)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    thing
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let weight = words.weight {
                        Text(weight)
                            .fontWeight(row.passed ? .regular : .semibold)
                            .foregroundStyle(row.passed ? Theme.muted : Theme.ink)
                            .fixedSize()
                    }
                }
                if let when = words.when {
                    Text(when)
                        .font(.callout)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, 8)
            .padding(.leading, row.next ? 14 : 6)
            .padding(.trailing, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                if row.next {
                    Theme.brand.opacity(0.14)
                        .overlay(alignment: .leading) {
                            Theme.brand.frame(width: 4)
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }
            .padding(.vertical, row.next ? 4 : 0)
        }
    }

    /// `.roadthing`: bold, with "Next " before it in the brand colour on the next row. A date's name is
    /// the person's own words, shown as text.
    private var thing: Text {
        let name = Text(verbatim: words.thing)
            .fontWeight(row.passed ? .regular : .bold)
            .foregroundStyle(row.passed ? Theme.muted : Theme.ink)
        guard let next = words.next else { return name }
        return Text("\(Text(verbatim: next).fontWeight(.bold).foregroundStyle(Theme.brand))\(name)")
    }
}

/// `foldButton`: a row that opens and closes what is under it, its words in the brand colour and "▾" or
/// "▴" at its end, 44 points high. `line` draws the line the page draws over it in the road; the weigh-in
/// log's has none. `identifier` is the button's, for the UI tests.
struct FoldButton: View {
    private let label: String
    private let open: Bool
    private let line: Bool
    private let identifier: String
    private let action: () -> Void

    init(_ label: String, open: Bool, line: Bool, identifier: String, action: @escaping () -> Void) {
        self.label = label
        self.open = open
        self.line = line
        self.identifier = identifier
        self.action = action
    }

    var body: some View {
        VStack(spacing: 0) {
            if line {
                Rectangle()
                    .fill(Theme.line)
                    .frame(height: 1)
            }
            Button(action: action) {
                HStack(spacing: 8) {
                    Text(verbatim: label)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(open ? "▴" : "▾")
                        .accessibilityHidden(true)
                }
                .fontWeight(.semibold)
                .foregroundStyle(Theme.brand)
                .padding(.horizontal, line ? 6 : 0)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            // The page's `aria-expanded`.
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .accessibilityIdentifier(identifier)
        }
    }
}
