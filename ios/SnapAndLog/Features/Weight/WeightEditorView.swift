import SnapLogCore
import SwiftUI

/// The Weight screen's fields, for its one focus: the top row's weight, a special date's name, a size,
/// and the weight a size fitted at.
nonisolated enum WeightField: Hashable {
    case weight
    case dateName
    case size(SizeKind)
    case sizeWeight(SizeKind)
}

/// What the editor asks the Weight screen to do: each sends a request, as the page's `run()` does, or
/// closes the editor.
struct RoadEditorActions {
    let done: () -> Void
    let saveDate: () -> Void
    let removeDate: (SpecialDate) -> Void
    let saveSize: (SizeKind) -> Void
    let removeSize: (SizeKind) -> Void
}

/// The editor behind the road's Edit: `editPanel` in public/app.js, drawn as `.editroad` in
/// public/style.css draws it, in the road card's place. "Your dates and sizes" and Done; what is said over
/// everything (`ui.editError`); the special dates, each with Change and Remove, then "Add a date" or the
/// date's form; then the waist and shirt sizes, each with Change and Remove, or a line asking for one, or
/// its form. `RoadEditor`, `SpecialDateForm`, `SpecialDateEntry`, `SizeKind` and `SizeForm` (core) have
/// the words and the checks.
struct RoadEditorView: View {
    let answer: WeightsAnswer
    /// The phone's date when the screen last looked: the holidays are offered from it, and a day is
    /// written with its year when it is not this one's, as the page writes them against its `today`.
    let today: String
    /// `ui.editError`.
    let error: String?
    @Binding var dateForm: SpecialDateForm?
    @Binding var waistForm: SizeForm?
    @Binding var shirtForm: SizeForm?
    /// The date form's calendar is open.
    @Binding var pickingDay: Bool
    var focus: FocusState<WeightField?>.Binding
    let held: Held<WeightField>?
    /// A save or a remove is out: Change and Remove wait for it.
    let sending: Bool
    let actions: RoadEditorActions

    var body: some View {
        Card {
            // `.roadhead`: the title, and Done at the end of its line.
            HStack(spacing: 8) {
                Text(RoadEditor.title)
                    .font(.title3.bold())
                    .foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                DoneButton(action: actions.done)
                    .accessibilityIdentifier("road-edit-done")
            }
            if let error {
                ErrorLine(error)
            }
            section(RoadEditor.datesHeading)
            if answer.specialDates.isEmpty {
                Text(RoadEditor.noDates)
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(RoadEditor.listed(answer.specialDates, changing: dateForm?.id)) { date in
                dateEntry(date)
            }
            if let current = dateForm {
                SpecialDateFormView(
                    form: openForm($dateForm, last: current), dates: answer.specialDates, today: today,
                    pickingDay: $pickingDay, focus: focus, held: held, save: actions.saveDate, cancel: { dateForm = nil }
                )
            } else {
                WideButton(RoadEditor.addDate) { dateForm = SpecialDateForm() }
            }
            section(RoadEditor.sizesHeading)
            sizePart(.waist, $waistForm)
            sizePart(.shirt, $shirtForm)
        }
    }

    /// `.editsection`: a heading in the editor.
    private func section(_ title: String) -> some View {
        Text(title)
            .font(.body.bold())
            .foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 6)
    }

    /// `dateEntry`: the date's name, the line under it, Change and Remove. Remove sends at once, as on
    /// the page.
    private func dateEntry(_ date: SpecialDate) -> some View {
        let when = SpecialDateEntry.when(date, today: today, written: RoadCardView.written, monthDay: RoadCardView.monthDay)
        return EditorEntry {
            VStack(alignment: .leading, spacing: 2) {
                // The person's own words, shown as text.
                Text(verbatim: date.name)
                    .fontWeight(.bold)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(when)
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } buttons: {
            EntryButton("Change", color: Theme.ink) { dateForm = SpecialDateForm(changing: date) }
                .accessibilityLabel(SpecialDateEntry.changeLabel(date))
            EntryButton("Remove", color: Theme.warn) { actions.removeDate(date) }
                .accessibilityLabel(SpecialDateEntry.removeLabel(date))
        }
        .disabled(sending)
    }

    /// `sizeEntry`: the size's form while it is open; else the size given with Change and Remove, or a
    /// line asking for one with its button.
    @ViewBuilder
    private func sizePart(_ kind: SizeKind, _ form: Binding<SizeForm?>) -> some View {
        if let current = form.wrappedValue {
            SizeFormView(
                form: openForm(form, last: current), focus: focus, held: held, save: { actions.saveSize(kind) },
                cancel: { form.wrappedValue = nil }
            )
        } else if let shown = kind.shown(in: answer) {
            EditorEntry {
                VStack(alignment: .leading, spacing: 2) {
                    Text(shown.headline)
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if shown.noneSmaller {
                        Text(SizeShown.noneSmallerWords)
                            .font(.callout)
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } buttons: {
                EntryButton("Change", color: Theme.ink) { form.wrappedValue = SizeForm(kind: kind, answer: answer) }
                    .accessibilityLabel(kind.changeLabel)
                EntryButton("Remove", color: Theme.warn) { actions.removeSize(kind) }
                    .accessibilityLabel(kind.removeLabel)
            }
            .disabled(sending)
        } else {
            EditorEntry {
                Text(kind.intro)
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } buttons: {
                EntryButton(kind.add, color: Theme.ink) { form.wrappedValue = SizeForm(kind: kind, answer: answer) }
            }
        }
    }
}

/// A binding to the form in `optional`, for the form's view, which is shown while the form is open. Once
/// the form is closed it reads `last`, the form as the view was drawn with it, and writes nothing. Not
/// `Binding(optional)`, which force-unwraps: SwiftUI reads the form's view's bindings once more after a
/// save has closed the form, and that stopped the app (`BindingOperations.ForceUnwrapping.get` in the
/// crash reports of the simulator run of 2026-12-09, iOS 26.5).
private func openForm<Value: Sendable>(_ optional: Binding<Value?>, last: Value) -> Binding<Value> {
    Binding(
        get: { optional.wrappedValue ?? last },
        set: { value in
            if optional.wrappedValue != nil { optional.wrappedValue = value }
        }
    )
}

/// `.entry`: what it is, then its buttons, which go under it when the line is too narrow, under a line
/// across the card.
private struct EditorEntry<Words: View, Buttons: View>: View {
    private let words: Words
    private let buttons: Buttons

    init(@ViewBuilder words: () -> Words, @ViewBuilder buttons: () -> Buttons) {
        self.words = words()
        self.buttons = buttons()
    }

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(Theme.line)
                .frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    words
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 8) { buttons }
                }
                VStack(alignment: .leading, spacing: 4) {
                    words
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 8) { buttons }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .padding(.top, 8)
        }
    }
}

/// Done in the editor's head: `button.primary.tap`, as wide as its word.
private struct DoneButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(RoadEditor.done)
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.brandInk)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Theme.brand, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .fixedSize()
    }
}

/// `.wraprow`: Save and Cancel side by side, or one under the other when they do not fit.
private struct FormButtons: View {
    let save: String
    let saveAction: () -> Void
    let cancelID: String
    let cancel: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { buttons }
            VStack(spacing: 8) { buttons }
        }
    }

    @ViewBuilder
    private var buttons: some View {
        PrimaryButton(save, action: saveAction)
        WideButton(SpecialDateForm.cancel, action: cancel)
            .accessibilityIdentifier(cancelID)
    }
}

/// `dateFormView`: the holidays to pick from (a new date only), the name, the day, "Repeats every year",
/// the line of help, what the server said, and Save date or Save changes with Cancel.
private struct SpecialDateFormView: View {
    @Binding var form: SpecialDateForm
    /// The person's dates, whose names are not offered again.
    let dates: [SpecialDate]
    let today: String
    @Binding var pickingDay: Bool
    var focus: FocusState<WeightField?>.Binding
    let held: Held<WeightField>?
    let save: () -> Void
    let cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(form.title)
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
                .padding(.top, 6)
            let offered = form.suggestions(today: today, dates: dates)
            if !offered.isEmpty {
                Text(SpecialDateForm.pickHint)
                    .font(.callout)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                // `.holidays`: two to a line on a phone, each its name and its day.
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], alignment: .leading, spacing: 8) {
                    ForEach(Array(offered.enumerated()), id: \.offset) { index, holiday in
                        HolidayButton(holiday: holiday, day: written(holiday.day)) { form.pick(holiday) }
                            .accessibilityIdentifier("holiday-\(index)")
                    }
                }
            }
            LabelledField(label: SpecialDateForm.nameLabel) {
                TextField(SpecialDateForm.nameLabel, text: name, prompt: Theme.placeholder(SpecialDateForm.namePlaceholder))
                    .focused(focus, equals: .dateName)
                    .accessibilityLabel(SpecialDateForm.nameLabel)
                    .accessibilityIdentifier("date-name")
            }
            HeldLine(held, at: .dateName)
            LabelledField(label: SpecialDateForm.dayLabel) {
                dayButton
            }
            CheckBox(SpecialDateForm.yearlyLabel, isOn: $form.yearly, id: "date-yearly")
            Text(SpecialDateForm.help)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let error = form.error {
                ErrorLine(error)
            }
            FormButtons(save: form.saveTitle, saveAction: save, cancelID: "date-cancel", cancel: cancel)
        }
        // The calendar always has a day chosen, and a tap on the chosen day changes nothing, so with no
        // day yet it opens on today as the form's day: today is then picked by closing it.
        .onChange(of: pickingDay) { _, open in
            if open, form.day.isEmpty { form.day = today }
        }
    }

    /// The name as typed, kept to 60 UTF-16 units as the page's `maxlength="60"` keeps it.
    private var name: Binding<String> {
        Binding(
            get: { form.name },
            set: { form.name = SpecialDateForm.limited($0) }
        )
    }

    /// A day as the road writes it, with its year when it is not this year's.
    private func written(_ day: String) -> String {
        RoadCardView.written(day, RoadCard.showsYear(day, today: today))
    }

    /// The day field: the day as a word, or "Choose a day" until the calendar is first opened. It opens a
    /// calendar from the field's first day (`dayMin`: 1900 for a date that repeats, else 2000) to the last
    /// day of 2100.
    private var dayButton: some View {
        let words = form.day.isEmpty ? SpecialDateForm.noDay : written(form.day)
        return Button { pickingDay = true } label: {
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
        .accessibilityLabel(SpecialDateForm.dayLabel)
        .accessibilityValue(words)
        .accessibilityIdentifier("date-day")
        .popover(isPresented: $pickingDay) {
            DatePicker(SpecialDateForm.dayLabel, selection: picked, in: range, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .tint(Theme.brand)
                .padding(12)
                .frame(minWidth: 320)
                .presentationCompactAdaptation(.popover)
        }
    }

    private var range: ClosedRange<Date> {
        let first = Days.parseDay(form.firstDay) ?? .distantPast
        let last = Days.parseDay(Days.shiftDay(SpecialDateForm.lastDay, 1)).map { $0.addingTimeInterval(-1) } ?? .distantFuture
        return first...max(first, last)
    }

    /// The calendar shows the form's day; a day picked becomes the form's and closes the calendar.
    private var picked: Binding<Date> {
        Binding(
            get: { Days.parseDay(form.day) ?? Days.parseDay(today) ?? Date() },
            set: { date in
                form.day = Days.localDay(date)
                pickingDay = false
            }
        )
    }
}

/// `.holidays button`: a holiday's name and, under it, its day; it only fills the form.
private struct HolidayButton: View {
    let holiday: HolidaySuggestion
    let day: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(holiday.name)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(day)
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
    }
}

/// `sizeEntry` with its form open: the title, the line of help, the size (a number for the waist, a
/// choice for the shirt) and the weight it fitted at side by side, what the server said, and Save with
/// Cancel.
private struct SizeFormView: View {
    @Binding var form: SizeForm
    var focus: FocusState<WeightField?>.Binding
    let held: Held<WeightField>?
    let save: () -> Void
    let cancel: () -> Void
    @Environment(\.dynamicTypeSize) var typeSize

    var body: some View {
        let kind = form.kind
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
        return VStack(alignment: .leading, spacing: 10) {
            Rectangle()
                .fill(Theme.line)
                .frame(height: 1)
            Text(kind.title)
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
            Text(kind.hint)
                .font(.callout)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            layout {
                LabelledField(label: kind.inputLabel) {
                    sizeInput(kind)
                }
                .frame(maxWidth: .infinity)
                LabelledField(label: SizeForm.weightLabel) {
                    TextField(SizeForm.weightLabel, text: $form.weight, prompt: Text(verbatim: ""))
                        .keyboardType(.decimalPad)
                        .focused(focus, equals: .sizeWeight(kind))
                        .accessibilityLabel(SizeForm.weightLabel)
                        .accessibilityIdentifier("\(kind.rawValue)-weight")
                }
                .frame(maxWidth: .infinity)
            }
            HeldLine(held, at: .size(kind))
            HeldLine(held, at: .sizeWeight(kind))
            if let error = form.error {
                ErrorLine(error)
            }
            FormButtons(save: kind.save, saveAction: save, cancelID: "\(kind.rawValue)-cancel", cancel: cancel)
        }
    }

    /// The waist as typed, or the shirt size chosen from "Choose" and `SizeForm.shirtSizes`.
    @ViewBuilder
    private func sizeInput(_ kind: SizeKind) -> some View {
        switch kind {
        case .waist:
            TextField(kind.inputLabel, text: $form.size, prompt: Text(verbatim: ""))
                .keyboardType(.decimalPad)
                .focused(focus, equals: .size(kind))
                .accessibilityLabel(kind.inputLabel)
                .accessibilityIdentifier("waist-size")
        case .shirt:
            Picker(kind.inputLabel, selection: $form.size) {
                Text(SizeForm.choose).tag("")
                ForEach(SizeForm.shirtSizes, id: \.self) { size in
                    Text(size).tag(size)
                }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(Theme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("shirt-size")
        }
    }
}
