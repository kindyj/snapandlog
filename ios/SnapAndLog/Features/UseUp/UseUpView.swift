import SnapLogCore
import SwiftUI

/// "Use up what's left": `viewFinish` in public/app.js, with its words, pushed over Today by its "Use up the
/// N left". A food looked up with the AI, scanned, or typed in from its label, and how many grams of it use
/// up the calories left; for a few foods eaten together, how many of each, with a weight to type or keep for
/// each and, for two, a slider between them. "Add it to today" saves it as a meal.
///
/// What the screen holds is `UseUpDraft`, kept by Today, so it is as it was when the camera or the label,
/// which open over it, close; a food from them is put in it (`TodayView`).
///
/// - No button is greyed out but where nothing could be done: "Look it up with AI" and Add put the cursor in
///   the field that is missing, and say which under it.
/// - A refusal is said under the first card, as on the page, and brought into view, as is the food after a
///   tap on a recent lookup, which is below it.
/// - While a request is out the screen is covered, and neither Back nor a swipe leaves it. The list of
///   recent lookups loads on its own, with the screen in use.
struct UseUpView: View {
    /// The day the meal goes on: the one Today showed.
    let day: String
    @Binding var draft: UseUpDraft
    /// Opens the camera over this screen.
    let openScan: () -> Void
    /// Called once the meal is saved, with what Today then says (`MealSaved.notice`).
    let onAdded: (String?) -> Void

    /// The fields that take the cursor.
    nonisolated enum Field: Hashable {
        case form(UseUpDraft.Field)
        /// The grams of a food of several, by its place.
        case grams(Int)
        case search
    }

    /// What is brought into view.
    private nonisolated enum Place: Hashable {
        case error, found
    }

    @Environment(AppModel.self) private var model
    @State private var error: String?
    /// The field that holds "Look it up" or "Add" back, empty or with a number Add cannot use, until the
    /// next press or anything typed.
    @State private var held: Held<UseUpDraft.Field>?
    /// What the overlay says while a request is out ("" for a removal, as on the page); nil when none is.
    @State private var busy: String?
    /// Each number field's selection, set to the whole of it when it gains the cursor. Dropped when its text
    /// is changed under it, since it is about the text as it was.
    @State private var selections: [Field: TextSelection] = [:]
    @State private var scrollTarget: Place?
    @FocusState private var focus: Field?
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52
    @ScaledMetric(relativeTo: .body) private var gramsWidth: CGFloat = 84

    var body: some View {
        ScrollViewReader { scroller in
            Page {
                Text(UseUp.intro)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                formCard
                if let error {
                    ErrorLine(error)
                        .accessibilityIdentifier("use-up-error")
                        .id(Place.error)
                }
                if let found = draft.found {
                    foundCard(found)
                        .id(Place.found)
                }
                lookupsCard
            }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                scrollTarget = nil
                // On the next turn of the main thread, once what it names is on the page.
                Task { @MainActor in
                    withAnimation { scroller.scrollTo(target, anchor: .top) }
                }
            }
        }
        .navigationTitle(UseUp.title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy != nil)
        .background { SwipeBackLock(locked: busy != nil) }
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focus = nil }
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        .onChange(of: focus) { before, now in moved(from: before, to: now) }
        .onChange(of: typedFields) { held = nil }
        // Several foods' weights, typed, kept or slid; not cut as the cursor leaves a field.
        .onChange(of: draft.foodEdits) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        // Again when the screen comes back from the camera before the list had loaded.
        .task { await loadLookups() }
    }

    /// What has been typed in the fields `held` can name.
    private var typedFields: [String] {
        [draft.kcal, draft.food, draft.one?.name ?? "", draft.one?.kcal ?? "", draft.one?.grams ?? ""]
    }

    // MARK: The cursor

    /// The cursor left a grams field: what does not fit is cut to what does. It came to a number field: the
    /// whole of it is selected, as the page's `onfocus: select()` does.
    private func moved(from before: Field?, to now: Field?) {
        if case .grams(let i)? = before, draft.several?.typing == i {
            selections = [:]
            draft.leaveGrams()
        }
        guard let now, number(now) != nil else { return }
        // On the next turn of the main thread, once the field has put its own cursor where it was tapped.
        Task { @MainActor in
            guard focus == now, let text = number(now) else { return }
            selections[now] = TextSelection(range: text.startIndex..<text.endIndex)
        }
    }

    /// What a number field shows; nil for a field of text.
    private func number(_ field: Field) -> String? {
        switch field {
        case .form(.caloriesToUse): draft.kcal
        case .form(.kcal): draft.one?.kcal
        case .form(.grams): draft.one?.grams
        case .grams(let i): draft.grams(i)
        case .form(.food), .form(.name), .search: nil
        }
    }

    private func selection(_ field: Field) -> Binding<TextSelection?> {
        Binding(get: { selections[field] }, set: { selections[field] = $0 })
    }

    // MARK: The form

    private var formCard: some View {
        Card {
            FormNumberField(
                UseUp.caloriesToUseLabel, text: Binding(get: { draft.kcal }, set: { draft.typeCalories($0) }),
                selection: selection(.form(.caloriesToUse)), field: .form(.caloriesToUse), focus: $focus, id: "use-up-calories", centred: false
            )
            HeldLine(held, at: .caloriesToUse)
            FormTextField(
                UseUpDraft.foodLabel, text: Binding(get: { draft.food }, set: { draft.typeFood($0) }),
                field: .form(.food), focus: $focus, id: "use-up-food", prompt: UseUpDraft.foodPlaceholder
            )
            .submitLabel(.search)
            .onSubmit { lookUp() }
            HeldLine(held, at: .food)
            // Side by side where both fit on one line, else one under the other.
            ViewThatFits(in: .horizontal) {
                EqualWidthRow { lookUpButton; scanButton }
                VStack(spacing: 10) { lookUpButton; scanButton }
            }
            if let ai = model.user?.ai {
                Text(UseUpDraft.aiLine(ai, when: localWhen))
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("use-up-ai")
            }
            if draft.found == nil {
                LinkButton(UseUpDraft.haveTheLabel) { enterFromLabel() }
            }
        }
    }

    /// The main button until there is a food; then Add is.
    @ViewBuilder private var lookUpButton: some View {
        if draft.found == nil {
            PrimaryButton(draft.lookUpButton) { lookUp() }
        } else {
            WideButton(draft.lookUpButton) { lookUp() }
        }
    }

    private var scanButton: some View {
        WideButton(UseUpDraft.scan) {
            guard busy == nil else { return }
            focus = nil
            error = nil
            openScan()
        }
    }

    // MARK: The food

    private func foundCard(_ found: UseUpDraft.Found) -> some View {
        Card {
            if let reused = draft.reused, let line = draft.reusedLine {
                Text(line)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("use-up-reused")
                LinkButton(UseUpDraft.askAgain) { askAgain(reused) }
            }
            switch found.foods {
            case .one(let one): oneFood(one)
            case .several(let several): severalFoods(several)
            }
            if !found.notes.isEmpty {
                Text(found.notes)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("use-up-notes")
            }
            if let credit = found.credit {
                FoodCredit(parts: credit)
            }
            if let product = found.product {
                LabelReportControl(product: product, busy: $busy)
                    .id(product.labelID)
            }
            SlotChooser(slot: $draft.slot)
            PrimaryButton(ProductAmount.addLabel(dayName: DayName.of(day, today: Days.localDay(Date())))) { add() }
        }
    }

    /// One food: its grams, and the numbers they come from, to be changed.
    @ViewBuilder private func oneFood(_ one: UseUp.One) -> some View {
        if let answer = one.answer(kcalToUse: draft.kcal) {
            Text("\(Text("\(wholeNumber(answer.grams)) g").font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(one.ofName).font(.title3).foregroundStyle(Theme.muted))")
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("use-up-amount")
            planLine(one.detail(answer, calories: wholeNumber(answer.calories)))
        } else {
            Text(UseUp.One.noAnswer)
                .font(.title3)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("use-up-amount")
        }
        FormTextField(UseUp.One.nameLabel, text: typed(\.name), field: .form(.name), focus: $focus, id: "use-up-name")
        HeldLine(held, at: .name)
        HStack(alignment: .bottom, spacing: 8) {
            FormNumberField(
                UseUp.One.kcalLabel, text: typed(\.kcal), selection: selection(.form(.kcal)), field: .form(.kcal), focus: $focus,
                id: "use-up-kcal", centred: false
            )
            FormNumberField(
                UseUp.One.gramsLabel, text: typed(\.grams), selection: selection(.form(.grams)), field: .form(.grams), focus: $focus,
                id: "use-up-in-grams", centred: false
            )
        }
        HeldLine(held, at: .kcal)
        HeldLine(held, at: .grams)
        small(UseUp.One.labelHint)
    }

    /// A field of the one food, as typed.
    private func typed(_ path: WritableKeyPath<UseUp.One, String>) -> Binding<String> {
        Binding(get: { draft.one?[keyPath: path] ?? "" }, set: { draft.one?[keyPath: path] = $0 })
    }

    /// Several foods: a row for each, the total, and for two foods the slider.
    @ViewBuilder private func severalFoods(_ several: UseUp.Several) -> some View {
        let shown = several.shown(kcalToUse: draft.kcal)
        ForEach(Array(shown.rows.enumerated()), id: \.offset) { i, row in
            foodRow(i, several, row)
        }
        HeldLine(held, at: .grams)
        totalRow(shown)
        if let unused = shown.unused {
            small(UseUp.unusedLine(wholeNumber(unused)))
                .accessibilityIdentifier("use-up-unused")
        }
        small(several.hint)
        if shown.noCalories {
            Text(UseUp.noCaloriesLine)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let slider = several.slider {
            splitSlider(slider)
        }
        if !shown.macros.isEmpty {
            planLine(shown.macros)
        }
    }

    /// A food's name and Keep, then its grams to type in, its measure and its calories.
    private func foodRow(_ i: Int, _ several: UseUp.Several, _ row: UseUp.ShownRow) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                Text(several.foods[i].name)
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    selections = [:]
                    draft.keep(i)
                } label: {
                    Text(row.keepWord)
                        .fontWeight(row.kept ? .semibold : .regular)
                        .foregroundStyle(row.kept ? Theme.brandInk : Theme.ink)
                        .padding(.horizontal, 12)
                        .frame(minWidth: 56, minHeight: 44)
                        .background(row.kept ? Theme.brand : Theme.card, in: RoundedRectangle(cornerRadius: 12))
                        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(row.kept ? Theme.brand : Theme.line, lineWidth: 1) }
                        .contentShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(several.keepLabel(i))
                .accessibilityAddTraits(row.kept ? .isSelected : [])
                .accessibilityIdentifier("use-up-keep-\(i)")
            }
            HStack(alignment: .center, spacing: 8) {
                TextField(
                    text: Binding(get: { draft.grams(i) }, set: { draft.typeGrams(i, $0) }), selection: selection(.grams(i)),
                    prompt: Text(verbatim: "")
                ) {
                    Text(several.gramsLabel(i))
                }
                .keyboardType(.decimalPad)
                .foregroundStyle(Theme.ink)
                .focused($focus, equals: .grams(i))
                .accessibilityLabel(several.gramsLabel(i))
                .accessibilityIdentifier("use-up-grams-\(i)")
                .padding(10)
                .frame(width: gramsWidth)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line, lineWidth: 1) }
                Text("g")
                    .foregroundStyle(Theme.ink)
                    .accessibilityHidden(true)
                Text(row.measure)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("use-up-measure-\(i)")
                Text("\(wholeNumber(row.calories)) kcal")
                    .foregroundStyle(Theme.ink)
                    .fixedSize()
                    .accessibilityIdentifier("use-up-row-kcal-\(i)")
            }
            line
        }
    }

    private func totalRow(_ shown: UseUp.Shown) -> some View {
        HStack(spacing: 8) {
            Text("\(wholeNumber(shown.totalGrams)) g")
                .frame(minWidth: gramsWidth, alignment: .leading)
            Text(UseUp.totalWord)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text("\(wholeNumber(shown.totalCalories)) kcal")
                .fixedSize()
        }
        .fontWeight(.bold)
        .foregroundStyle(Theme.ink)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("use-up-total")
    }

    /// The slider of two foods, with a word at each end. It moves without steps, which iOS would draw as
    /// marks; `UseUpDraft` takes the nearest of the page's 1,000. Only a drag, or VoiceOver's swipe, moves
    /// it here: what it is given back is the thumb it already shows.
    private func splitSlider(_ slider: UseUp.Slider) -> some View {
        VStack(spacing: 2) {
            Slider(
                value: Binding(get: { draft.thumb }, set: { v in
                    guard v.rounded() != draft.thumb else { return }
                    selections = [:]
                    draft.slide(to: v)
                }),
                in: 0...1000
            ) {
                Text(slider.label)
            }
            .tint(Theme.brand)
            .accessibilityIdentifier("use-up-slider")
            HStack(alignment: .top, spacing: 12) {
                small(slider.start)
                Spacer(minLength: 0)
                small(slider.end)
                    .multilineTextAlignment(.trailing)
            }
            .accessibilityHidden(true)
        }
    }

    /// `.planline` in public/style.css.
    private func planLine(_ words: String) -> some View {
        Text(words)
            .font(.title3)
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("use-up-detail")
    }

    /// `.muted.small`.
    private func small(_ words: String) -> some View {
        Text(words)
            .font(.subheadline)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var line: some View {
        Rectangle()
            .fill(Theme.line)
            .frame(height: 1)
    }

    // MARK: Recent lookups

    private var lookupsCard: some View {
        Card {
            Text(RecentLookups.title)
                .font(.title3.bold())
                .foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
            if draft.lookups.offersSearch {
                TextField(
                    RecentLookups.findLabel, text: Binding(get: { draft.lookups.filter }, set: { draft.lookups.filter = AgainList.limited($0) }),
                    prompt: Theme.placeholder(RecentLookups.findPrompt)
                )
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                .foregroundStyle(Theme.ink)
                .focused($focus, equals: .search)
                .accessibilityLabel(RecentLookups.findLabel)
                .accessibilityIdentifier("lookups-search")
                .padding(10)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line, lineWidth: 1) }
            }
            if let note = draft.lookups.note {
                small(note)
                    .accessibilityIdentifier("lookups-note")
            }
            ForEach(draft.lookups.shown) { entry in
                lookupRow(entry)
            }
        }
    }

    /// A saved lookup: its text, which uses it, when it was last used, and "Ask again" and "Remove".
    private func lookupRow(_ entry: SavedLookup) -> some View {
        let today = Days.localDay(Date())
        let used = entry.usedLine { DayName.of($0, today: today) }
        let when = entry.logged
            ? Text("\(used) · \(Text(SavedLookup.loggedWord).foregroundStyle(Theme.brand))")
            : Text(used)
        let line = when
            .font(.subheadline)
            .foregroundStyle(Theme.muted)
            .accessibilityIdentifier("lookup-used-\(entry.id)")
        return VStack(alignment: .leading, spacing: 0) {
            Button { use(entry) } label: {
                Text(entry.text)
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(entry.useLabel)
            .accessibilityIdentifier("lookup-use-\(entry.id)")
            // On one line where it fits, else the two actions under the line.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) {
                    line.lineLimit(1)
                    Spacer(minLength: 0)
                    actions(entry)
                }
                VStack(alignment: .leading, spacing: 0) {
                    line.fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 24) { actions(entry) }
                }
            }
            self.line
        }
    }

    @ViewBuilder private func actions(_ entry: SavedLookup) -> some View {
        Button { askAgain(entry) } label: { action(SavedLookup.askWord, Theme.brand) }
            .buttonStyle(.plain)
            .accessibilityLabel(entry.askLabel)
            .accessibilityIdentifier("lookup-ask-\(entry.id)")
        Button { remove(entry) } label: { action(SavedLookup.removeWord, Theme.warn) }
            .buttonStyle(.plain)
            .accessibilityLabel(entry.removeLabel)
            .accessibilityIdentifier("lookup-remove-\(entry.id)")
    }

    private func action(_ word: String, _ colour: Color) -> some View {
        Text(word)
            .font(.subheadline)
            .foregroundStyle(colour)
            .fixedSize()
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }

    /// `loadLookups`: asked again when the list changed while it was out. One given up because the screen
    /// went is not a failure.
    private func loadLookups() async {
        while draft.lookups.isLoading {
            let asked = draft.lookups.changes
            do {
                let answer = try await model.api.recentLookups()
                guard !Task.isCancelled else { return }
                if draft.lookups.loaded(answer, asked: asked) { return }
            } catch {
                guard !Task.isCancelled else { return }
                draft.lookups.loadFailed()
                return
            }
        }
    }

    // MARK: The buttons

    /// "Look it up with AI": text that matches a saved lookup is answered from it by the server, with no AI.
    private func lookUp() {
        guard busy == nil else { return }
        held = nil
        switch draft.lookUp() {
        case .missing(let field):
            hold(field)
        case .refused(let why, let field):
            fail(why)
            focus = .form(field)
        case .send(let food):
            run(UseUpDraft.lookingUp) {
                let answer = try await withTimeInTheBackground("Look up a food") {
                    try await model.api.foodLookup(FoodLookup.lookUp(food))
                }
                if let refused = draft.show(answer) { fail(refused) }
            }
        }
    }

    /// Says which field is empty, under it, and puts the cursor in it.
    private func hold(_ field: UseUpDraft.Field) {
        held = Held(field, UseUpDraft.words(missing: field))
        focus = .form(field)
    }

    /// "I have the label, so I will enter its calories".
    private func enterFromLabel() {
        guard busy == nil else { return }
        error = nil
        draft.enterFromLabel()
    }

    /// A recent lookup tapped.
    private func use(_ entry: SavedLookup) {
        ask(entry, UseUpDraft.loading, FoodLookup.use(entry.id))
    }

    /// "Ask again" on a recent lookup, or "Ask the AI again" on the food from one.
    private func askAgain(_ entry: SavedLookup) {
        ask(entry, UseUpDraft.askingAgain, FoodLookup.ask(entry.id))
    }

    private func ask(_ entry: SavedLookup, _ words: String, _ request: APIRequest) {
        run(words) {
            do {
                let answer = try await withTimeInTheBackground("Look up a food") { try await model.api.foodLookup(request) }
                if let refused = draft.show(answer, for: entry) {
                    fail(refused)
                } else {
                    scrollTarget = .found
                }
            } catch let refusal as APIError where refusal.status == 404 {
                draft.gone(entry.id)
                throw refusal
            }
        }
    }

    /// "Remove" on a recent lookup.
    private func remove(_ entry: SavedLookup) {
        run("") {
            try await model.api.removeLookup(entry.id)
            draft.removed(entry.id)
        }
    }

    /// "Add it to today": the food or foods as shown, then Today. iOS is asked for time to finish should the
    /// person switch apps: tried again, it would add the meal twice.
    private func add() {
        guard busy == nil else { return }
        held = nil
        switch draft.add(day: day, slot: draft.slot ?? Slots.slotForTime(Date())) {
        case .nothing:
            return
        case .missing(let field):
            hold(field)
        case .refused(let words, let field):
            held = Held(field, words)
            // Several foods have a grams field each, and no one food's: the first takes the cursor.
            focus = field == .grams && draft.several != nil ? .grams(0) : .form(field)
        case .send(let body):
            run("Saving…") {
                let saved = try await withTimeInTheBackground("Save a meal") { try await model.api.saveMeal(id: nil, body) }
                onAdded(saved.notice)
            }
        }
    }

    /// The page's `run`: the last refusal goes, the screen is covered while `work` is out, and its failure is
    /// said.
    private func run(_ words: String, _ work: @escaping @MainActor () async throws -> Void) {
        guard busy == nil else { return }
        focus = nil
        error = nil
        busy = words
        Task {
            do {
                try await work()
            } catch {
                if let message = APIError.message(for: error) { fail(message) }
            }
            busy = nil
        }
    }

    private func fail(_ words: String) {
        error = words
        scrollTarget = .error
    }
}
