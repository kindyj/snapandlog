import SnapLogCore
import SwiftUI
import UIKit

/// Settings: the daily calorie goal (A9 of #31), the goal card of `viewSettings` in public/app.js, with
/// its words (`GoalForm`). "A number I choose" is the fixed goal (PUT /api/me); "Worked out from my
/// weight" is the calculated plan (PUT /api/plan): sex and birth year, height, activity, pace or a day to
/// reach the goal weight by, the goal weight with the weights suggested for a man's height, and the day
/// the plan starts. Saving a number while a plan is on ends the plan (DELETE /api/plan).
///
/// What Safari checks before the page sends anything is checked first (`GoalForm.check`): an empty field
/// is said under its row and gets the cursor, or its calendar opens; a value the field would refuse is
/// said in WebKit's words above Save. The server's refusals are said there in its words, and the form
/// stays as typed. Saved, the card starts again from the account as the server answered it.
///
/// Settings starts the card again each time the tab is selected (`go("settings")`); Weight's "Set a goal
/// weight" opens it on the plan with the cursor in the goal weight (`openGoalWeight`).
struct GoalCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    private let user: User
    /// Opened from Weight's "Set a goal weight": the goal weight comes into view with the cursor in it.
    private let atGoalWeight: Bool
    /// What the busy screen over Settings says while the goal is saved.
    @Binding private var busy: String?
    private let focus: FocusState<GoalForm.Field?>.Binding
    private let scroller: ScrollViewProxy
    @State private var form: GoalForm
    @State private var error: String?
    /// The empty field that holds "Save goal" back, said under its row until the next press or a change
    /// to the form, the choice of goal included.
    @State private var held: Held<GoalForm.Field>?
    /// The date field whose calendar is open.
    @State private var picking: GoalForm.Field?

    init(user: User, atGoalWeight: Bool, busy: Binding<String?>, focus: FocusState<GoalForm.Field?>.Binding, scroller: ScrollViewProxy) {
        self.user = user
        self.atGoalWeight = atGoalWeight
        _busy = busy
        self.focus = focus
        self.scroller = scroller
        let today = Days.localDay(Date())
        _form = State(initialValue: atGoalWeight ? GoalForm.atGoalWeight(user, today: today) : GoalForm(user: user, today: today))
    }

    var body: some View {
        Card {
            LabelledField(label: GoalForm.heading) {
                menu(GoalForm.heading, id: "goal-mode", selection: $form.mode) {
                    ForEach(GoalForm.Mode.allCases, id: \.self) { mode in
                        Text(mode.words).tag(mode)
                    }
                }
            }
            switch form.mode {
            case .fixed:
                LabelledField(label: GoalForm.calorieLabel) {
                    numberField(GoalForm.calorieLabel, text: $form.calorieGoal, field: .calorieGoal, id: "goal-calories", keyboard: .numberPad)
                }
                .id(GoalForm.Field.calorieGoal)
                HeldLine(held, at: .calorieGoal)
            case .plan:
                plan
            }
            if let error {
                ErrorLine(error)
            }
            PrimaryButton(GoalForm.save) { save() }
        }
        .onChange(of: form) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        .onChange(of: picking) { _, open in
            // An empty day takes the day its calendar opens on (`GoalForm.opened`).
            guard let open else { return }
            form.opened(open, today: Days.localDay(Date()))
        }
        .onAppear {
            guard atGoalWeight else { return }
            // `openGoalWeight`: the goal weight in the middle of the screen, with the cursor in it. On the
            // next turn, once the card it is in is on screen.
            Task { @MainActor in
                scroller.scrollTo(GoalForm.Field.goalWeight, anchor: .center)
                focus.wrappedValue = .goalWeight
            }
        }
    }

    // MARK: The calculated plan

    @ViewBuilder
    private var plan: some View {
        Text(GoalForm.planIntro)
            .font(.callout)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
        Text(GoalForm.equationLine)
            .font(.callout)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
        Link(destination: GoalForm.equationLink) {
            Text(GoalForm.equationSource)
                .font(.callout)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .tint(Theme.brand)
        .accessibilityIdentifier("goal-equation-source")
        Text(GoalForm.doctorLine)
            .font(.callout)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
        row {
            LabelledField(label: GoalForm.sexLabel) {
                menu(GoalForm.sexLabel, id: "goal-sex", selection: Binding(get: { form.shownSex }, set: { form.sex = $0 })) {
                    ForEach(GoalForm.sexes.indices, id: \.self) { i in
                        Text(GoalForm.sexes[i].words).tag(GoalForm.sexes[i].value)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            LabelledField(label: GoalForm.birthYearLabel) {
                numberField(GoalForm.birthYearLabel, text: $form.birthYear, field: .birthYear, id: "goal-birth-year", keyboard: .numberPad)
            }
            .frame(maxWidth: .infinity)
            .id(GoalForm.Field.birthYear)
        }
        HeldLine(held, at: .birthYear)
        row {
            LabelledField(label: GoalForm.feetLabel) {
                numberField(GoalForm.feetLabel, text: $form.feet, field: .feet, id: "goal-feet", keyboard: .numberPad)
            }
            .frame(maxWidth: .infinity)
            .id(GoalForm.Field.feet)
            LabelledField(label: GoalForm.inchesLabel) {
                numberField(GoalForm.inchesLabel, text: $form.inches, field: .inches, id: "goal-inches", keyboard: .decimalPad)
            }
            .frame(maxWidth: .infinity)
            .id(GoalForm.Field.inches)
        }
        HeldLine(held, at: .feet)
        HeldLine(held, at: .inches)
        LabelledField(label: GoalForm.activityLabel) {
            menu(GoalForm.activityLabel, id: "goal-activity", selection: Binding(get: { form.shownActivity }, set: { form.activity = $0 })) {
                ForEach(GoalForm.activityLevels.indices, id: \.self) { i in
                    Text(GoalForm.activityLevels[i].words).tag(GoalForm.activityLevels[i].value)
                }
            }
        }
        LabelledField(label: GoalForm.paceLabel) {
            menu(GoalForm.paceLabel, id: "goal-pace", selection: Binding(get: { form.shownPace }, set: { form.pace = $0 })) {
                ForEach(GoalForm.paces.indices, id: \.self) { i in
                    Text(GoalForm.paces[i].words).tag(GoalForm.paces[i].value)
                }
            }
        }
        if form.byDate {
            LabelledField(label: GoalForm.goalDayLabel) {
                dayButton(.goalDay, label: GoalForm.goalDayLabel, day: form.goalDay, id: "goal-day")
            }
            .id(GoalForm.Field.goalDay)
            HeldLine(held, at: .goalDay)
        }
        if let line = form.paceLine(user: user) {
            Text(line)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("goal-pace-line")
        }
        row {
            LabelledField(label: form.goalWeightLabel) {
                numberField(form.goalWeightLabel, text: $form.goalWeight, field: .goalWeight, id: "goal-weight", keyboard: .decimalPad)
            }
            .frame(maxWidth: .infinity)
            .id(GoalForm.Field.goalWeight)
            LabelledField(label: GoalForm.startDayLabel) {
                dayButton(.startDay, label: GoalForm.startDayLabel, day: form.startDay, id: "goal-start-day")
            }
            .frame(maxWidth: .infinity)
            .id(GoalForm.Field.startDay)
        }
        HeldLine(held, at: .goalWeight)
        HeldLine(held, at: .startDay)
        let suggestions = form.suggestions
        if !suggestions.isEmpty {
            Text(GoalForm.suggestionsHint)
                .font(.callout)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            row(alignment: .top) {
                ForEach(Array(suggestions.enumerated()), id: \.offset) { index, suggestion in
                    SuggestionButton(suggestion: suggestion) { form.pick(suggestion) }
                        .accessibilityIdentifier("goal-suggestion-\(index)")
                }
            }
            Text(GoalForm.suggestionsNote)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: The fields

    /// The page's `.row`: side by side, as the page lays them out; at the accessibility text sizes, one
    /// under another.
    private func row<Content: View>(alignment: VerticalAlignment = .bottom, @ViewBuilder _ content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(alignment: alignment, spacing: 8))
        return layout { content() }
    }

    /// A `<select>`: a menu showing the choice it holds.
    private func menu<Value: Hashable, Choices: View>(
        _ label: String, id: String, selection: Binding<Value>, @ViewBuilder choices: () -> Choices
    ) -> some View {
        Picker(label, selection: selection, content: choices)
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(Theme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(id)
    }

    /// An `<input type="number">`, its text as typed.
    private func numberField(
        _ label: String, text: Binding<String>, field: GoalForm.Field, id: String, keyboard: UIKeyboardType
    ) -> some View {
        TextField(label, text: text, prompt: Text(verbatim: ""))
            .keyboardType(keyboard)
            .focused(focus, equals: field)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
    }

    /// An `<input type="date">`: the day as the phone writes a date, or "Choose a day" while empty. It opens
    /// a calendar between the field's first and last days, which closes when a day is picked.
    private func dayButton(_ field: GoalForm.Field, label: String, day: String, id: String) -> some View {
        let words = day.isEmpty ? SpecialDateForm.noDay : Self.written(day)
        return Button {
            focus.wrappedValue = nil
            picking = field
        } label: {
            HStack(spacing: 4) {
                Text(words)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text("▾")
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(words)
        .accessibilityIdentifier(id)
        .popover(isPresented: Binding(get: { picking == field }, set: { if !$0, picking == field { picking = nil } })) {
            DatePicker(label, selection: picked(field), in: range(field), displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .tint(Theme.brand)
                .padding(12)
                .frame(minWidth: 320)
                .presentationCompactAdaptation(.popover)
        }
    }

    /// The days a field's calendar offers: the goal day from the plan's start (`min`), the start from 2000;
    /// both to the last day of 2100, as the server takes them.
    private func range(_ field: GoalForm.Field) -> ClosedRange<Date> {
        let firstDay = field == .goalDay ? form.firstGoalDay : GoalForm.firstDay
        let first = Days.parseDay(firstDay) ?? .distantPast
        let last = Days.parseDay(Days.shiftDay(GoalForm.lastDay, 1)).map { $0.addingTimeInterval(-1) } ?? .distantFuture
        return first...max(first, last)
    }

    /// The calendar shows the field's day, or while it is empty the day it opens on; a day picked becomes
    /// the field's and closes it.
    private func picked(_ field: GoalForm.Field) -> Binding<Date> {
        Binding(
            get: { Days.parseDay(form.shownDay(field, today: Days.localDay(Date()))) ?? Date() },
            set: { date in
                let picked = Days.localDay(date)
                if field == .goalDay { form.goalDay = picked } else { form.startDay = picked }
                picking = nil
            }
        )
    }

    /// A day as the phone writes a date with its year: "May 1, 2027".
    private static func written(_ day: String) -> String {
        guard let date = Days.parseDay(day) else { return day }
        return date.formatted(date: .abbreviated, time: .omitted)
    }

    // MARK: Saving

    /// Save goal (`save` in `viewSettings`): what Safari checks of the form first, then PUT /api/plan for
    /// a plan, or PUT /api/me for a number and, while a plan is still on in its answer, DELETE /api/plan,
    /// under "Saving…". Saved, the card starts again from the account as answered; refused, the server's
    /// words are said above Save and the form stays as typed.
    private func save() {
        guard busy == nil else { return }
        let body: GoalBody
        held = nil
        switch form.check(today: Days.localDay(Date())) {
        case .missing(let field):
            held = Held(field, GoalForm.words(missing: field))
            take(field)
            return
        case .refused(let words, let field):
            error = words
            if Self.typed.contains(field) { take(field) }
            return
        case .send(let checked):
            body = checked
        }
        error = nil
        focus.wrappedValue = nil
        picking = nil
        busy = "Saving…"
        Task {
            do {
                let saved: User = try await withTimeInTheBackground("Save the calorie goal") {
                    switch body {
                    case .plan(let plan):
                        return try await model.api.savePlan(plan)
                    case .fixed(let goal):
                        let changed = try await model.api.saveCalorieGoal(goal)
                        // Kept at once, as the page's `state.user =`, should ending the plan then fail.
                        model.update(changed)
                        guard GoalBody.endsAPlan(changed) else { return changed }
                        return try await model.api.endPlan()
                    }
                }
                model.update(saved)
                form = GoalForm(user: saved, today: Days.localDay(Date()))
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            busy = nil
        }
    }

    /// The fields typed into, which take the cursor.
    private static let typed: Set<GoalForm.Field> = [.calorieGoal, .birthYear, .feet, .inches, .goalWeight]

    /// Takes the person to a field, as a browser does to the first it refuses: into view, then the cursor
    /// in a typed one, or a day's calendar open. A typed one goes near the top, its label with it: the
    /// cursor alone brings only the line of text into view, its label left under the top of the page, and
    /// what is wrong with it is said above Save, which the keyboard and its Done would cover were it lower.
    private func take(_ field: GoalForm.Field) {
        if Self.typed.contains(field) {
            picking = nil
            scroller.scrollTo(field, anchor: UnitPoint(x: 0.5, y: 0.01))
            focus.wrappedValue = field
        } else {
            focus.wrappedValue = nil
            scroller.scrollTo(field, anchor: .center)
            picking = field
        }
    }
}

/// One suggested goal weight (`.row` of buttons in `viewSettings`): the weight in bold over its body fat.
/// It only fills the goal weight.
private struct SuggestionButton: View {
    let suggestion: GoalWeightSuggestion
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Text(suggestion.weightWords)
                    .fontWeight(.bold)
                    .foregroundStyle(Theme.ink)
                Text(suggestion.fatWords)
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 8)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(suggestion.weightWords + ", " + suggestion.fatWords)
    }
}
