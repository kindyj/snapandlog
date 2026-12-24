import SnapLogCore
import SwiftUI

/// Today: `viewToday` in public/app.js, with its words. A day at a time, back and forward and back to
/// today; the day's calories against its goal, the line about a calculated goal, the macros and the protein
/// line; the server's message about the account's AI uses, until it is closed; the four parts of the day
/// with their meals, each opening the meal editor. Not here yet: the admins' warnings.
///
/// The day is the phone's local date (`Days.localDay`), and the server is asked for it as it is.
///
/// "Log a food" and a part's "+ Add" push the Log screen (`LogFoodView`), and its Barcode pushes "Scan a
/// barcode" over it (`BarcodeView`), its Label the same screen on the label for a food with no barcode,
/// and its Again "Log a meal again" (`AgainListView`) with "Log it again" over that (`AgainAmountView`). An
/// estimate, Numbers or "Change the foods first" puts the meal editor in place of the screens over Today,
/// so Back from the editor comes here, as on the page. The editor's "Log this again in a different amount"
/// puts "Log it again" in its place. "Use up the N left" pushes "Use up what's left" (`UseUpView`), whose "Scan
/// a barcode" pushes the same screen as Barcode does, but comes back with the food. Whenever the screens over
/// Today are all gone, saved, deleted or not, the day is loaded again (`go("today")`).
///
/// Back in the foreground, the day shown is loaded again, since the person may have changed it on the
/// website or another phone meanwhile; a meal tapped before that answer comes opens once it has, on the
/// fresh copy, so an old copy is never saved over a newer edit (`TodayFreshness`). It opens once, and
/// only if the person is still on Today. The account is asked for again then too (`SignedInView`), and when
/// the day is loaded by hand (a pull, "Try again"). A day asked for with other goals than the account has
/// now is not shown (`DayHeld`): it is asked for again.
struct TodayView: View {
    /// A screen over Today.
    nonisolated enum Route: Hashable {
        /// "Log a food" on this day, in this part of the day, or nil for the clock's.
        case log(day: String, slot: String?)
        /// "Scan a barcode", over the Log screen, for its day and part of the day.
        case barcode(day: String, slot: String?)
        /// The nutrition label for a food with no barcode, over the Log screen, for its day and part of the day.
        case label(day: String, slot: String?)
        /// "Log a meal again", over the Log screen, for its day and part of the day.
        case again(day: String, slot: String?)
        /// "Log it again" on a meal: over the list, or in the editor's place from its "Log this again in a
        /// different amount".
        case againAmount(AgainPick, day: String, slot: String?)
        /// The meal editor on this draft.
        case meal(MealDraft)
        /// "Use up what's left" on this day.
        case useUp(day: String)
        /// "Scan a barcode" over it.
        case useUpScan(day: String)
    }

    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    /// The phone's date when the screen last looked; it moves on when the app comes back on a new day.
    @State private var today = Days.localDay(Date())
    /// The day shown.
    @State private var day = Days.localDay(Date())
    /// The server's last answer for `day`; nil until it comes.
    @State private var held: DayHeld?
    @State private var error: String?
    /// What Today says after a save (`state.notice`): the photos taken off to make room; or after a
    /// sign-up with an email address, where its link went (`AppModel.startNotice`).
    @State private var notice: String?
    /// Why the server's message about the AI uses could not be closed. Apart from `error`, whose "Try again"
    /// loads the day: here OK, still on the card, is what tries again.
    @State private var closeError: String?
    /// The message's OK was pressed and is not answered yet.
    @State private var closing = false
    /// The screens over Today: none, the Log screen (and "Scan a barcode" over it), or the editor.
    @State private var path: [Route] = []
    /// What "Use up what's left" holds, from the press of its button. It outlasts the camera over that
    /// screen, which puts a food in it.
    @State private var useUp = UseUpDraft(calories: 0, slot: nil)
    /// The app went to the background since it last came back.
    @State private var wentAway = false
    /// Whether the meals shown may be out of date since a return, and a meal tapped meanwhile.
    @State private var freshness = TodayFreshness()
    /// The day is being loaded again after a return, until it is fresh.
    @State private var reloading = false
    /// The tab shown. With an empty `path`, Today's own page is what the person sees. Read when a
    /// waiting tap's answer comes, from state the app sets, rather than kept with `onAppear` and
    /// `onDisappear`: Apple does not document when those are called around tabs and a trip to the
    /// background.
    @Binding private var tab: AppTab
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52

    init(tab: Binding<AppTab>) {
        _tab = tab
    }

    /// The account's goals now.
    private var goals: DayGoals? { model.user.map { DayGoals($0) } }

    /// The server's answer for `day`; nil while it loads, and once the account's goals have changed since
    /// it was asked for.
    private var answer: DayAnswer? { held?.answer(for: goals) }

    var body: some View {
        NavigationStack(path: $path) {
            Page {
                dayNav
                if answer?.showsStorageFullNotice == true {
                    Card {
                        Text(DayAnswer.storageFullNotice)
                            .foregroundStyle(Theme.warn)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                summaryCard
                if let error {
                    ErrorLine(error)
                    WideButton("Try again") { tryAgain() }
                }
                if let closeError { ErrorLine(closeError) }
                if let notice {
                    Text(notice)
                        .foregroundStyle(Theme.brand)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let message = model.user?.ai?.notice { aiNoticeCard(message) }
                PrimaryButton("Log a food") { logFood(nil) }
                if let answer, let left = UseUp.offered(left: DaySummary(meals: answer.meals, goal: answer.calorieGoal).left) {
                    WideButton(UseUp.button(left: wholeNumber(left))) { openUseUp(left) }
                }
                if let answer {
                    if answer.meals.isEmpty {
                        Text("Nothing logged for this day.")
                            .foregroundStyle(Theme.muted)
                    }
                    ForEach(Slots.groupBySlot(answer.meals, slot: \.slot, calories: \.calories), id: \.label) { group in
                        SlotGroupView(group: group, logFood: { logFood($0) }, edit: { edit($0) })
                    }
                } else if error == nil {
                    Text("Loading…")
                        .foregroundStyle(Theme.muted)
                }
            }
            .refreshable { await refresh() }
            // No navigation bar here: `Page` covers the clock with a strip of the page's colour.
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .log(let day, let slot):
                    LogFoodView(day: day, slot: slot) { draft in
                        // The editor takes the Log screen's place: Back from it is Today.
                        path = [.meal(draft)]
                    } openBarcode: { slot in
                        path.append(.barcode(day: day, slot: slot))
                    } openLabel: { slot in
                        path.append(.label(day: day, slot: slot))
                    } openAgain: { slot in
                        path.append(.again(day: day, slot: slot))
                    }
                case .again(let day, let slot):
                    AgainListView { pick in
                        path.append(.againAmount(pick, day: day, slot: slot))
                    }
                case .againAmount(let pick, let day, let slot):
                    AgainAmountView(pick: pick, day: day, slot: slot) { draft in
                        // The editor takes the place of every screen over Today: Back from it is Today.
                        path = [.meal(draft)]
                    } onAdded: { said in
                        // Logged again: Today, which loads the day again.
                        notice = said
                        path = []
                    }
                case .barcode(let day, let slot):
                    BarcodeView(day: day, slot: slot) {
                        // A scanned food added to the day: Today, which loads the day again.
                        path = []
                    }
                case .label(let day, let slot):
                    BarcodeView(day: day, slot: slot, start: .label) {
                        // A food from a label added to the day: Today, which loads the day again.
                        path = []
                    }
                case .useUp(let day):
                    UseUpView(day: day, draft: $useUp) {
                        path.append(.useUpScan(day: day))
                    } onAdded: { said in
                        // Added to the day: Today, which loads the day again.
                        notice = said
                        path = []
                    }
                case .useUpScan(let day):
                    BarcodeView(day: day, slot: nil, onFood: { product in
                        // The food in place on "Use up what's left", which is under the camera.
                        useUp.show(product)
                        path = [.useUp(day: day)]
                    }, onAdded: {})
                case .meal(let draft):
                    MealEditorView(draft: draft) { said in
                        notice = said
                        path = []
                    } onLogAgain: { pick in
                        // In the editor's place, on the day shown, in the part of the day the clock says
                        // (`beginEntry()`): Back from it is Today.
                        path = [.againAmount(pick, day: day, slot: nil)]
                    }
                }
            }
        }
        .task(id: day) {
            closeError = nil
            await load()
        }
        // After a sign-up with an email address: where its link went, as the page says it on Today.
        .onAppear {
            if let said = model.takeStartNotice() { notice = said }
        }
        // Back from the Log screen or the editor, saved, deleted or not: the day again, as the page's
        // `go("today")` loads it.
        .onChange(of: path) { before, now in
            if !before.isEmpty, now.isEmpty { Task { await load() } }
        }
        // The goals changed while Today was shown: the day again, with them. Changed under another tab,
        // the day is loaded when Today is selected (`.task(id: day)`).
        .onChange(of: goals) { _, now in
            if now != nil, tab == .today { reload() }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: wentAway = true
            case .active where wentAway:
                wentAway = false
                cameBack()
            default: break
            }
        }
    }

    // MARK: The day

    private var dayNav: some View {
        VStack(spacing: 6) {
            HStack {
                DayArrow("‹", label: "Previous day") { show(Days.shiftDay(day, -1)) }
                Spacer(minLength: 8)
                Text(dayLabel)
                    .font(.title2.bold())
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                DayArrow("›", label: "Next day") { show(Days.shiftDay(day, 1)) }
                    .disabled(day >= today)
            }
            if day != today {
                Button("Back to today") { show(today) }
                    .foregroundStyle(Theme.brand)
                    .frame(minHeight: 44)
            }
        }
    }

    /// `dayLabel(day)`: "Today", "Yesterday", or the date as the phone writes a short weekday, month and day.
    private var dayLabel: String { DayName.of(day, today: today) }

    /// `changeDay`: what was shown and what was said about it go, and the new day loads. A meal tapped on
    /// the day left no longer opens.
    private func show(_ next: String) {
        guard next != day else { return }
        day = next
        held = nil
        error = nil
        closeError = nil
        notice = nil
        freshness.forgetTap()
    }

    /// Back in the foreground from the background. On a new day, a screen left on today moves to it;
    /// either way the day shown is asked for again, since the person may have logged to it or changed a
    /// meal in it elsewhere (the website, another phone) meanwhile.
    private func cameBack() {
        freshness.cameBack()
        let now = Days.localDay(Date())
        if now != today {
            let next = TodayDay.onReturn(shown: day, todayBefore: today, todayNow: now)
            today = now
            if next != day {
                show(next) // the new day loads (`.task(id: day)`)
                return
            }
        }
        reload()
    }

    /// Loads the day shown again after a return or a change of the account's goals, one load at a time,
    /// until a load asked for after the last of them is answered: one while a load is out needs another.
    /// Stops at a failure or a change of day, which loads the new day itself.
    private func reload() {
        guard !reloading else { return }
        reloading = true
        Task {
            while await load(), !freshness.isFresh || answer == nil {}
            reloading = false
        }
    }

    /// The day and the account again, asked for by hand.
    private func refresh() async {
        let account = Task { await model.refreshUser() }
        await load()
        await account.value
    }

    private func tryAgain() {
        error = nil
        Task { await refresh() }
    }

    /// GET /api/days/<day>. An answer for a day no longer shown is dropped. An answer asked for since the
    /// last return makes the day fresh again, and opens a meal tapped while it was not, if Today is still
    /// what the person sees. An answer asked for with other goals than the account has now is dropped too,
    /// and the day asked for again. True when the day shown was answered.
    @discardableResult
    private func load() async -> Bool {
        let asked = day
        let since = freshness.asked
        let askedWith = goals
        do {
            let fresh = try await model.api.day(asked)
            guard asked == day else { return false }
            error = nil
            guard askedWith == goals else {
                reload()
                return true
            }
            held = DayHeld(fresh, askedWith: askedWith)
            switch freshness.answered(asked: since, onToday: tab == .today && path.isEmpty) {
            case .open(let id):
                if let meal = fresh.meals.first(where: { $0.id == id }) {
                    path = [.meal(MealDraft(editing: meal))]
                }
            case .loadAgain:
                reload()
            case .nothing:
                break
            }
            return true
        } catch {
            guard asked == day else { return false }
            freshness.forgetTap()
            if let message = APIError.message(for: error) { self.error = message }
            return false
        }
    }

    /// A meal's card tapped: the editor, on a copy of it. Opening it clears what Today said, as `go` does.
    /// While the day shown may be out of date (since a return), it waits for the day to load again and
    /// opens on the fresh copy; a meal gone from it meanwhile opens nothing, and its card is gone too.
    private func edit(_ meal: Meal) {
        error = nil
        closeError = nil
        notice = nil
        if freshness.tapped(meal.id) {
            path = [.meal(MealDraft(editing: meal))]
        } else {
            reload()
        }
    }

    /// "Log a food" or a part's "+ Add": the Log screen, on the day shown (`startEntry`). Opening it
    /// clears what Today said, as `go` does, and a meal tapped while the day was loading no longer opens.
    private func logFood(_ slot: String?) {
        error = nil
        closeError = nil
        notice = nil
        freshness.forgetTap()
        path = [.log(day: day, slot: slot)]
    }

    /// "Use up the N left" (`beginEntry()` and a new `state.finish`): the screen on the day shown, in the part
    /// of the day the clock says. It clears what "Log a food" does.
    private func openUseUp(_ left: Double) {
        error = nil
        closeError = nil
        notice = nil
        freshness.forgetTap()
        useUp = UseUpDraft(calories: left, slot: Slots.slotForTime(Date()))
        path = [.useUp(day: day)]
    }

    // MARK: The message about the AI uses

    /// `aiNoticeCard`: a message the server has for this account, on every day shown, until OK is answered.
    private func aiNoticeCard(_ message: AIAllowance.Notice) -> some View {
        Card {
            Text(message.text)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("ai-notice")
            WideButton("OK") { closeAINotice() }
                .disabled(closing)
        }
    }

    /// OK. The card goes once the server has answered with the account without the message; it remembers, so
    /// a failure, or the app closed before the request arrives, leaves the message to be shown again.
    private func closeAINotice() {
        guard !closing else { return }
        closing = true
        closeError = nil
        Task {
            do {
                model.update(try await model.api.closeAINotice())
            } catch {
                closeError = APIError.message(for: error)
            }
            closing = false
        }
    }

    // MARK: The summary card

    private var summaryCard: some View {
        // `data?.calorie_goal ?? state.user.calorie_goal`: the account's goal while the day loads.
        let summary = DaySummary(meals: answer?.meals ?? [], goal: answer?.calorieGoal ?? model.user?.calorieGoal ?? 0)
        return Card {
            Text("\(Text(wholeNumber(summary.calories)).font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(" kcal").font(.title3).foregroundStyle(Theme.muted))")
            Bar(fraction: summary.barFraction, over: summary.isOver, height: 14)
            leftLine(summary)
            if let line = PlanLine.text(
                day: answer, planStartDay: model.user?.planStartDay, pacePct: model.user?.pacePct, number: { $0.formatted() }
            ) {
                Text(line)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("plan-line")
            }
            HStack(alignment: .top, spacing: 8) {
                macro(summary.protein, "Protein")
                macro(summary.carbs, "Carbs")
                macro(summary.fat, "Fat")
            }
            .padding(.top, 4)
            if let line = summary.proteinLine(goal: answer?.proteinGoalG) {
                proteinLine(line)
            }
        }
    }

    /// "1,196 left of 2,000", or "713 over your 2,000 goal".
    private func leftLine(_ summary: DaySummary) -> some View {
        let count = wholeNumber(summary.leftOrOver)
        let goal = summary.goal.formatted()
        let line = summary.isOver
            ? Text("\(Text("\(count) over").bold().foregroundStyle(Theme.warn)) your \(goal) goal")
            : Text("\(Text("\(count) left").bold().foregroundStyle(Theme.ink)) of \(goal)")
        return line
            .font(.title3)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// One of the three under the bar: "61 g" over "Protein". The page writes these without grouping.
    private func macro(_ grams: Double, _ name: String) -> some View {
        VStack(spacing: 2) {
            Text("\(JS.string(grams)) g")
                .font(.title2.bold())
                .foregroundStyle(Theme.ink)
            Text(name)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    /// `proteinLine`: a slim bar and "59 g protein left of 120 g", or "14 g protein over your 100 g goal".
    private func proteinLine(_ line: DaySummary.ProteinLine) -> some View {
        let count = wholeNumber(line.leftOrOver)
        let goal = line.goal.formatted()
        let words = line.isOver
            ? Text("\(Text("\(count) g protein over").bold().foregroundStyle(Theme.warn)) your \(goal) g goal")
            : Text("\(Text("\(count) g protein left").bold().foregroundStyle(Theme.ink)) of \(goal) g")
        return VStack(alignment: .leading, spacing: 6) {
            Bar(fraction: line.barFraction, over: line.isOver, height: 8)
            words
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 6)
    }
}

/// A number rounded as the page's `round` does, half up, then written as the phone writes one
/// (`toLocaleString`): "1,196" in the US. The amount screen's calories are written so too.
func wholeNumber(_ x: Double) -> String {
    let rounded = Numbers.round(x)
    return (rounded == 0 ? 0 : rounded).formatted(.number.precision(.fractionLength(0)))
}

/// `.daynav button`: a plain button with a large arrow.
private struct DayArrow: View {
    private let symbol: String
    private let label: String
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ symbol: String, label: String, action: @escaping () -> Void) {
        self.symbol = symbol
        self.label = label
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(symbol)
                .font(.system(size: 24))
                .foregroundStyle(Theme.ink)
                .frame(minWidth: 52, minHeight: 46)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(AsDrawn())
        .opacity(isEnabled ? 1 : 0.5)
        .accessibilityLabel(label)
    }
}

/// `.bar`: the track, filled to `fraction` in the brand colour, or the warning colour when over.
private struct Bar: View {
    let fraction: Double
    let over: Bool
    let height: CGFloat

    var body: some View {
        Capsule()
            .fill(Theme.track)
            .frame(height: height)
            .overlay(alignment: .leading) {
                GeometryReader { space in
                    Capsule()
                        .fill(over ? Theme.warn : Theme.brand)
                        .frame(width: space.size.width * fraction)
                }
            }
            .accessibilityHidden(true)
    }
}

/// `slotGroup`: a part of the day's heading with its calories, or "+ Add" when it has none, then its
/// meals. The heading of a part the person can add to starts a food in it; "Earlier entries" is a
/// plain heading.
private struct SlotGroupView: View {
    let group: Slots.Group<Meal>
    let logFood: (String?) -> Void
    let edit: (Meal) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let slot = group.slot {
                Button { logFood(slot) } label: { heading }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(group.label): log a food")
            } else {
                heading
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
            }
            ForEach(group.meals) { meal in
                MealCard(meal: meal) { edit(meal) }
            }
        }
        .padding(.top, 4)
    }

    private var heading: some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(group.label)
                    .font(.title3.bold())
                    .foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                if !group.meals.isEmpty {
                    Text("\(wholeNumber(group.calories)) kcal")
                        .font(.headline)
                        .foregroundStyle(Theme.ink)
                } else {
                    Text("+ Add")
                        .foregroundStyle(Theme.brand)
                }
            }
            .padding(.vertical, 6)
            .padding(.horizontal, 2)
            .frame(minHeight: 44)
            Rectangle()
                .fill(Theme.line)
                .frame(height: 1)
        }
        .contentShape(Rectangle())
    }
}

/// `mealCard`: the meal's photo (`MealThumb`, a plain tile when it has none), its title on at most two
/// lines, its foods on one, and its calories, unrounded by grouping as the page writes them.
private struct MealCard: View {
    let meal: Meal
    let tapped: () -> Void

    var body: some View {
        Button(action: tapped) {
            Card {
                HStack(spacing: 12) {
                    MealThumb(path: Photo.thumbURL(id: meal.id, thumbV: meal.thumbV))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(meal.title)
                            .fontWeight(.semibold)
                            .foregroundStyle(Theme.ink)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Text(meal.items.map(\.name).joined(separator: ", "))
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(JS.string(Numbers.round(meal.calories)))
                        .font(.title2.bold())
                        .foregroundStyle(Theme.ink)
                        .fixedSize()
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("meal-\(meal.id)")
    }
}
