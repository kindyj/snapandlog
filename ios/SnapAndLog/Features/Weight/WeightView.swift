import SnapLogCore
import SwiftUI

/// Weight: `viewWeight` in public/app.js, with its words. The top row logs a weigh-in for a day (the
/// day, a word that opens a date picker; the weight in pounds; Save); then the lead card and the road to
/// the goal (WeightRoadView.swift), or in the road's place the editor behind its Edit, with the special
/// dates and the sizes (WeightEditorView.swift); the chart once there are two weigh-ins, and the weigh-in
/// log behind one row, each weigh-in with Change and Delete.
///
/// Selecting the tab starts the screen again, as the page's `go("weight")` does: the top row back on
/// today with no weight, the road's folds, the editor and its forms and the log closed, nothing said, and
/// the weigh-ins asked for.
/// Back in the foreground they are asked for again, and a row left on today moves to the new today
/// (`TodayDay`).
struct WeightView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The tab shown: selecting this one starts the screen again.
    @Binding private var tab: AppTab
    /// The lead card's "Set a goal weight": Settings, at the goal weight (`openGoalWeight`).
    private let setGoalWeight: () -> Void
    /// The phone's date when the screen last looked.
    @State private var today = Days.localDay(Date())
    /// The server's answer; nil until the first comes.
    @State private var answer: WeightsAnswer?
    /// The day `answer` was asked for. The server works the road out for that day, so its rows' days are
    /// written against it ("Today", "Was due"), not against `today`, which can move on before the next
    /// answer comes.
    @State private var answerDay = Days.localDay(Date())
    /// What the top row says (`state.error`): a refusal, a failure, or a day the server would not take.
    @State private var error: String?
    /// The empty field that holds a weigh-in, a date or a size back, until the next press of its button
    /// or anything typed. Not in `error`, so a log still loading stays "Loading…".
    @State private var held: Held<WeightField>?
    /// The top row (`state.weightForm`): the day and the weight as typed.
    @State private var day = Days.localDay(Date())
    @State private var weight = ""
    /// The weigh-in log is open (`ui.logOpen`).
    @State private var logOpen = false
    /// The road's rows passed are shown (`ui.passedOpen`), and every row ahead (`ui.allOpen`).
    @State private var passedOpen = false
    @State private var allOpen = false
    @State private var pickingDay = false
    /// The editor behind the road's Edit takes the road's place (`ui.editing`), with what it says over
    /// everything in it (`ui.editError`): a remove refused, or a date removed meanwhile.
    @State private var editing = false
    @State private var editError: String?
    /// The editor's forms (`state.dateForm`, `state.waistForm`, `state.shirtForm`): nil while closed.
    @State private var dateForm: SpecialDateForm?
    @State private var waistForm: SizeForm?
    @State private var shirtForm: SizeForm?
    /// The date form's calendar is open.
    @State private var pickingDateDay = false
    /// "Saving…" over the screen while a weigh-in, a special date or a size is sent.
    @State private var busy: String?
    /// A save, a delete or a remove is out; another waits for it.
    @State private var sending = false
    /// Counts the loads, so only the last one asked is drawn.
    @State private var loads = 0
    /// The app went to the background since it last came back.
    @State private var wentAway = false
    /// The screen has started for the selection of the tab that shows it now.
    @State private var started = false
    /// The field with the cursor: the top row's weight, or one of the editor's.
    @FocusState private var focus: WeightField?

    private static let top = "weight-top"

    init(tab: Binding<AppTab>, setGoalWeight: @escaping () -> Void) {
        _tab = tab
        self.setGoalWeight = setGoalWeight
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroller in
                Page {
                    ScreenTitle("Weight")
                        .id(Self.top)
                    logRow
                    if let answer {
                        if let road = answer.road, let summary = answer.summary {
                            RoadLeadCard(lead: RoadLead(road: road, summary: summary), setGoalWeight: setGoalWeight)
                        }
                        if editing {
                            RoadEditorView(
                                answer: answer, today: today, error: editError,
                                dateForm: $dateForm, waistForm: $waistForm, shirtForm: $shirtForm,
                                pickingDay: $pickingDateDay, focus: $focus, held: held, sending: sending,
                                actions: RoadEditorActions(
                                    done: { closeEditor() },
                                    saveDate: { saveDate() },
                                    removeDate: { removeDate($0) },
                                    saveSize: { saveSize($0) },
                                    removeSize: { removeSize($0) }
                                )
                            )
                        } else {
                            RoadCardView(
                                card: RoadCard(answer: answer), unreadable: answer.roadUnreadable, today: answerDay,
                                passedOpen: $passedOpen, allOpen: $allOpen, edit: { openEditor() }
                            )
                        }
                        if let chart = WeightChart(weights: answer.weights, summary: answer.summary) {
                            Card { WeightChartView(chart: chart) }
                        }
                        if answer.weights.isEmpty {
                            Text("No weights logged yet.")
                                .foregroundStyle(Theme.muted)
                        } else {
                            weighInLog(answer) { edit($0, scroller) }
                        }
                    } else if error != nil {
                        WideButton("Try again") { tryAgain() }
                    } else {
                        Text("Loading…")
                            .foregroundStyle(Theme.muted)
                    }
                }
            }
            .onChange(of: dateForm?.typed) { held = nil }
            .onChange(of: waistForm?.typed) { held = nil }
            .onChange(of: shirtForm?.typed) { held = nil }
            .dropsRefusal(for: held) { dropRefusal(at: $0) }
            // No navigation bar: `Page` covers the clock with a strip of the page's colour.
            .toolbar(.hidden, for: .navigationBar)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { focus = nil }
                }
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        // Once for each selection of the tab. Selecting it again ran this twice in a row, and so asked
        // for the weigh-ins twice (the simulator run of 2026-12-09), hence `started`.
        .onChange(of: tab, initial: true) { _, now in
            if now != .weight {
                // From "Before you go on" to Settings and back, a weight typed before it is still there.
                if !model.needsConsent { started = false }
            } else if !started {
                started = true
                startAgain()
            }
        }
        // Agreed: the goal may have been changed in Settings meanwhile, and the road with it. On another tab,
        // Weight starts again when it is next selected, as after any other tab.
        .onChange(of: model.needsConsent) { _, asks in
            guard !asks else { return }
            if tab == .weight { cameBack() } else { started = false }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: wentAway = true
            case .active where wentAway:
                wentAway = false
                // Another tab is started again when Weight is selected.
                if tab == .weight { cameBack() }
            default: break
            }
        }
    }

    // MARK: The top row

    /// `logRow`: the day, the weight and "lb", Save, and what is said under them. One line, as the page
    /// lays it out; at the accessibility text sizes, one under another.
    private var logRow: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        return Card {
            layout {
                dayButton
                    // The day takes the room it needs first; a long one ("Sun, Nov 30, 2025") wraps.
                    .layoutPriority(1)
                TextField("Weight", text: $weight, prompt: Theme.placeholder("Weight"))
                    .keyboardType(.decimalPad)
                    .focused($focus, equals: .weight)
                    .foregroundStyle(Theme.ink)
                    .frame(minWidth: 72, maxWidth: .infinity)
                    .padding(10)
                    .background(Theme.background, in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line, lineWidth: 1) }
                    .accessibilityLabel("Weight in pounds")
                    .accessibilityIdentifier("weigh-in-weight")
                Text("lb")
                    .foregroundStyle(Theme.muted)
                    .fixedSize()
                    .accessibilityHidden(true)
                SaveButton { save() }
            }
            HeldLine(held, at: .weight)
            if let error {
                ErrorLine(error)
            }
        }
        .onChange(of: weight) { held = nil }
    }

    /// `.daypick`: the day as a word and "▾", which opens a calendar from Jan 1, 2000 to today.
    private var dayButton: some View {
        Button { pickingDay = true } label: {
            HStack(spacing: 4) {
                Text(dayWord)
                    .fixedSize(horizontal: false, vertical: true)
                Text("▾")
            }
            .fontWeight(.semibold)
            .foregroundStyle(Theme.brand)
            .padding(.horizontal, 6)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Day of this weigh-in")
        .accessibilityValue(dayWord)
        .accessibilityIdentifier("weigh-in-day")
        .popover(isPresented: $pickingDay) {
            DatePicker("Day of this weigh-in", selection: pickedDate, in: dayRange, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .tint(Theme.brand)
                .padding(12)
                .frame(minWidth: 320)
                .presentationCompactAdaptation(.popover)
        }
    }

    /// `pickedDay`: "Today", "Yesterday", "Wed, Dec 2", or with the year when it is not this year's.
    private var dayWord: String {
        switch WeighInRow.dayWord(day, today: today) {
        case .named(let name):
            return name
        case .date(let withYear):
            guard let date = Days.parseDay(day) else { return day }
            let style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
            return withYear ? date.formatted(style.year()) : date.formatted(style)
        }
    }

    /// From the first day the server takes to the end of today, so today can be picked and tomorrow not.
    private var dayRange: ClosedRange<Date> {
        let first = Days.parseDay(WeighInRow.firstDay) ?? .distantPast
        let last = Days.parseDay(Days.shiftDay(today, 1)).map { $0.addingTimeInterval(-1) } ?? Date()
        return first...max(first, last)
    }

    /// The calendar shows the row's day, and a day picked becomes it and closes the calendar. A day the
    /// server would not take is refused in the page's words and not kept (`onchange` in `logRow`).
    private var pickedDate: Binding<Date> {
        Binding(
            get: { Days.parseDay(day) ?? Days.parseDay(today) ?? Date() },
            set: { date in
                let picked = Days.localDay(date)
                error = WeighInRow.badDay(picked, today: today)
                if error == nil { day = picked }
                pickingDay = false
            }
        )
    }

    /// `save`: what Safari checks of the weight field first (`WeighInRow.check`), then the day, then
    /// PUT /api/weights/<day> under "Saving…"; saved, the row starts again on today and the log loads.
    /// Nothing typed sends nothing, says so under the row and puts the cursor in the field.
    private func save() {
        guard !sending else { return }
        let value: Double
        held = nil
        switch WeighInRow.check(weight) {
        case .empty:
            held = Held(.weight, MissingField.weight)
            focus = .weight
            return
        case .refused(let message):
            error = message
            focus = .weight
            return
        case .send(let typed):
            value = typed
        }
        if let bad = WeighInRow.badDay(day, today: Days.localDay(Date())) {
            error = bad
            return
        }
        let sentDay = day
        error = nil
        focus = nil
        busy = "Saving…"
        sending = true
        Task {
            do {
                try await withTimeInTheBackground("Save a weigh-in") {
                    try await model.api.saveWeighIn(day: sentDay, weightLb: value)
                }
                today = Days.localDay(Date())
                day = today
                weight = ""
                await load()
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            busy = nil
            sending = false
        }
    }

    // MARK: The weigh-in log

    /// `weighInLog`: "All 12 weigh-ins", which opens and closes the newest weigh-ins the server sent.
    private func weighInLog(_ answer: WeightsAnswer, editing: @escaping (WeighIn) -> Void) -> some View {
        Card {
            FoldButton(
                "All \(answer.weighIns.formatted()) \(WeighInLog.noun(answer.weighIns))",
                open: logOpen, line: false, identifier: "weigh-in-log"
            ) { logOpen.toggle() }
            if logOpen {
                if let shown = WeighInLog.newestShown(shown: answer.weights.count, total: answer.weighIns) {
                    Text(shown)
                        .font(.callout)
                        .foregroundStyle(Theme.muted)
                }
                ForEach(answer.weights) { weighIn in
                    WeighInEntry(
                        weighIn: weighIn,
                        day: entryDay(weighIn.day),
                        sending: sending,
                        change: { editing(weighIn) },
                        delete: { delete(weighIn) }
                    )
                }
            }
        }
    }

    /// `dayLabel`: "Today", "Yesterday", or the date as the phone writes a short weekday, month and day.
    private func entryDay(_ day: String) -> String {
        if let name = TodayDay.name(of: day, today: today) { return name }
        guard let date = Days.parseDay(day) else { return day }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    /// Change: the weigh-in's day and weight go in the top row, which comes into view with the cursor in
    /// the weight.
    private func edit(_ weighIn: WeighIn, _ scroller: ScrollViewProxy) {
        day = weighIn.day
        weight = WeighInRow.typed(weighIn.weightLb)
        error = nil
        withAnimation { scroller.scrollTo(Self.top, anchor: .top) }
        focus = .weight
    }

    /// Delete, once its question is answered (`WeighInEntry`): DELETE /api/weights/<day> with nothing over
    /// the screen, as the page does, then the log again.
    private func delete(_ weighIn: WeighIn) {
        guard !sending else { return }
        error = nil
        sending = true
        Task {
            do {
                try await withTimeInTheBackground("Delete a weigh-in") {
                    try await model.api.deleteWeighIn(day: weighIn.day)
                }
                await load()
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            sending = false
        }
    }

    // MARK: The editor behind the road's Edit

    /// Edit: the editor takes the road's place, with nothing said over it.
    private func openEditor() {
        editing = true
        editError = nil
    }

    /// Done (`done` in `editPanel`): the road again, with every form closed and nothing said.
    private func closeEditor() {
        editing = false
        editError = nil
        dateForm = nil
        waistForm = nil
        shirtForm = nil
        pickingDateDay = false
        focus = nil
    }

    /// Save date or Save changes (`save` in `dateFormView`): what Safari checks of the form first
    /// (`SpecialDateForm.check`), then POST, or PUT for a date being changed, under "Saving…". Saved, the
    /// form closes and the log loads again. Refused, the server's words are said in the form, which stays
    /// as typed; a date removed meanwhile (404) closes the form, says so over the editor, and loads.
    private func saveDate() {
        guard !sending, let form = dateForm else { return }
        let body: SpecialDateBody
        held = nil
        switch form.check() {
        case .missing(.name):
            held = Held(.dateName, SpecialDateForm.words(missing: .name))
            focus = .dateName
            return
        case .missing(.day):
            focus = nil
            pickingDateDay = true
            return
        case .refused(let words):
            dateForm?.error = words
            return
        case .send(let checked):
            body = checked
        }
        error = nil
        focus = nil
        busy = "Saving…"
        sending = true
        Task {
            do {
                try await withTimeInTheBackground("Save a special date") {
                    try await model.api.saveSpecialDate(id: form.id, body)
                }
                // Closed only if it is still the form sent, as the page's `state.dateForm === df`. Told by
                // the date it is for, not by its fields: putting the keyboard away can still commit text
                // (an autocorrection) after `form` was read, and a form left open would save a second date.
                if dateForm?.id == form.id { dateForm = nil }
                await load()
            } catch {
                switch RoadEditRefusal.from(error) {
                case .show(let words):
                    if dateForm?.id == form.id { dateForm?.error = words }
                case .gone(let words):
                    dateForm = nil
                    editError = words
                    await load()
                case .nothing:
                    break
                }
            }
            busy = nil
            sending = false
        }
    }

    /// Remove (`remove` in `dateEntry`): DELETE /api/special-dates/<id> at once, with nothing over the
    /// screen, as the page does; refused, the server's words go over the editor. The log loads again
    /// either way.
    private func removeDate(_ date: SpecialDate) {
        remove(.date(id: date.id))
    }

    /// Save waist size or Save shirt size (`save` in `sizeEntry`): what Safari checks of the form first
    /// (`SizeForm.check`), then PUT /api/waist or /api/shirt under "Saving…". Saved, the form closes and
    /// the log loads again; refused, the server's words are said in the form, which stays as typed.
    private func saveSize(_ kind: SizeKind) {
        guard !sending, let form = sizeForm(kind) else { return }
        let body: SizeBody
        held = nil
        switch form.check() {
        case .missing(let field):
            // The shirt's size is never missing: its choice is refused in Safari's words.
            let at = cursor(kind, field)
            held = at.map { Held($0, SizeForm.words(missing: field)) }
            focus = at
            return
        case .refused(let words, let field):
            changeSizeForm(kind) { $0.error = words }
            focus = cursor(kind, field)
            return
        case .send(let checked):
            body = checked
        }
        error = nil
        focus = nil
        busy = "Saving…"
        sending = true
        Task {
            do {
                try await withTimeInTheBackground("Save a size") {
                    try await model.api.saveSize(kind, body)
                }
                setSizeForm(kind, nil)
                await load()
            } catch {
                if let words = RoadEditRefusal.from(error).message {
                    changeSizeForm(kind) { $0.error = words }
                }
            }
            busy = nil
            sending = false
        }
    }

    /// Remove beside a size (`remove` in `sizeEntry`): DELETE /api/waist or /api/shirt, as a date's
    /// Remove does.
    private func removeSize(_ kind: SizeKind) {
        remove(.size(kind))
    }

    private enum Removal {
        case date(id: Int)
        case size(SizeKind)
    }

    /// A remove: sent at once, with nothing over the screen; refused, the server's words go over the
    /// editor (`ui.editError`); then the log loads again. When the session ended or the answer was thrown
    /// away nothing is said and nothing loads, as the page throws then.
    private func remove(_ what: Removal) {
        guard !sending else { return }
        error = nil
        sending = true
        Task {
            do {
                try await withTimeInTheBackground("Remove a special date or a size") {
                    switch what {
                    case .date(let id): try await model.api.removeSpecialDate(id: id)
                    case .size(let kind): try await model.api.removeSize(kind)
                    }
                }
                await load()
            } catch {
                if let words = RoadEditRefusal.from(error).message {
                    editError = words
                    await load()
                }
            }
            sending = false
        }
    }

    private func sizeForm(_ kind: SizeKind) -> SizeForm? {
        kind == .waist ? waistForm : shirtForm
    }

    private func setSizeForm(_ kind: SizeKind, _ form: SizeForm?) {
        if kind == .waist { waistForm = form } else { shirtForm = form }
    }

    /// Changes the size's form, if it is still open.
    private func changeSizeForm(_ kind: SizeKind, _ change: (inout SizeForm) -> Void) {
        guard var form = sizeForm(kind) else { return }
        change(&form)
        setSizeForm(kind, form)
    }

    /// The refusal said of what holds `field`, gone once an empty field is what holds it back. A log that
    /// never loaded keeps its failure, and with it "Try again".
    private func dropRefusal(at field: WeightField) {
        switch field {
        case .weight:
            if answer != nil { error = nil }
        case .dateName:
            dateForm?.error = nil
        case .size(let kind), .sizeWeight(let kind):
            changeSizeForm(kind) { $0.error = nil }
        }
    }

    /// Where the cursor goes for a size's field Save stopped at: into the field; the shirt's choice takes
    /// none.
    private func cursor(_ kind: SizeKind, _ field: SizeForm.Field) -> WeightField? {
        switch field {
        case .weight: return .sizeWeight(kind)
        case .size: return kind == .waist ? .size(kind) : nil
        }
    }

    // MARK: Loading

    /// `go("weight")`.
    private func startAgain() {
        today = Days.localDay(Date())
        day = today
        weight = ""
        logOpen = false
        passedOpen = false
        allOpen = false
        pickingDay = false
        error = nil
        held = nil
        editing = false
        editError = nil
        dateForm = nil
        waistForm = nil
        shirtForm = nil
        pickingDateDay = false
        Task { await load() }
    }

    /// Back in the foreground from the background: a row left on today moves to the new today, and the
    /// weigh-ins are asked for again, since they may have changed on the website or another phone.
    private func cameBack() {
        let now = Days.localDay(Date())
        if now != today {
            day = TodayDay.onReturn(shown: day, todayBefore: today, todayNow: now)
            today = now
        }
        Task { await load() }
    }

    private func tryAgain() {
        error = nil
        Task { await load() }
    }

    /// GET /api/weights?today=<the phone's date> (`loadWeights`). An answer to a load asked before the
    /// last is dropped. The first answer clears the failure that kept the screen empty. The day asked
    /// for is kept with the answer (`answerDay`).
    private func load() async {
        loads += 1
        let mine = loads
        let asked = Days.localDay(Date())
        do {
            let fresh = try await model.api.weights(today: asked)
            guard mine == loads else { return }
            if answer == nil { error = nil }
            answer = fresh
            answerDay = asked
        } catch {
            guard mine == loads else { return }
            if let message = APIError.message(for: error) { self.error = message }
        }
    }
}

/// The top row's Save: `button.primary`, as wide as its word.
private struct SaveButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("Save")
                .fontWeight(.semibold)
                .foregroundStyle(Theme.brandInk)
                .padding(.horizontal, 18)
                .frame(minHeight: 46)
                .background(Theme.brand, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .fixedSize()
    }
}

/// `.logentry`: the day with its 7-day average under it, the weight, then Change and Delete, which go
/// under them when the line is too narrow.
///
/// Delete asks first, where the website does not: "Delete the weigh-in for Yesterday, 185.3 lb?", as the
/// meal editor asks before "Delete meal". Why: Delete sits a thumb's width from Change, sends at once, and
/// a weight from weeks ago is seldom one the person can type in again. iOS 26 shows the question as a
/// popover with no Cancel, which can cover the entry it is about, so its title names the weigh-in; a tap
/// outside it cancels.
private struct WeighInEntry: View {
    let weighIn: WeighIn
    /// The day as `dayLabel` writes it.
    let day: String
    let sending: Bool
    let change: () -> Void
    let delete: () -> Void
    @State private var confirmingDelete = false

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(Theme.line)
                .frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    words
                    buttons
                }
                VStack(alignment: .trailing, spacing: 4) {
                    words
                    buttons
                }
            }
            .padding(.vertical, 6)
        }
        // On the entry, not on Delete: Delete is drawn in both of the layouts above.
        .confirmationDialog(
            WeighInLog.deleteQuestion(weighIn, day: day), isPresented: $confirmingDelete, titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) { delete() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("It cannot be undone.")
        }
    }

    private var words: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(day)
                    .foregroundStyle(Theme.ink)
                Text(WeighInLog.average(weighIn))
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
            }
            .fixedSize()
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(WeighInLog.weight(weighIn))
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
                .fixedSize()
        }
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            EntryButton("Change", color: Theme.ink, action: change)
                .accessibilityLabel(WeighInLog.changeLabel(weighIn))
            EntryButton("Delete", color: Theme.warn) { confirmingDelete = true }
                .accessibilityLabel(WeighInLog.deleteLabel(weighIn))
        }
        .disabled(sending)
    }
}

/// `.entryacts button`: a small plain button, 44 points high. The road's Edit and the editor's entries
/// use it too. Disabled, it is faded to half, except a red one, drawn as a disabled `DangerButton` is.
struct EntryButton: View {
    private let title: String
    private let color: Color
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, color: Color, action: @escaping () -> Void) {
        self.title = title
        self.color = color
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.callout)
                .foregroundStyle(redAndOff ? Theme.warnOff : color)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(redAndOff ? Theme.track : Theme.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(AsDrawn())
        .fixedSize()
        .opacity(isEnabled || redAndOff ? 1 : 0.5)
    }

    private var redAndOff: Bool { !isEnabled && color == Theme.warn }
}
