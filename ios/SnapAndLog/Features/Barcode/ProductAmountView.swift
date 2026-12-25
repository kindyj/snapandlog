import SnapLogCore
import SwiftUI

/// "Scanned food", or for a food from a label with no barcode "Food from a label": the product's card, then
/// "How much you ate", the amount card of `viewProduct` in public/app.js with its words (`ProductAmount`).
/// The amount is typed in the unit chosen (servings, the label's own unit, grams or millilitres, ounces),
/// the calories and macros follow it as it is typed, and "Add it to today" saves the food to the day as a
/// meal of its own (POST /api/meals), then closes back to Today, as the page does.
///
/// - The field starts at one serving, or empty when no serving is known (`Serving.productStart`). As the
///   page's field does, it selects what it holds when it gains the cursor, so typing replaces it.
/// - A lone comma typed is the decimal point (`ProductAmount.typed`).
/// - A change of unit converts the amount and keeps the grams behind it (`Serving.switchUnit`).
/// - "Add it" with no amount sends nothing, says under the field what to type or what is wrong
///   (`ProductAmount.words(held:)`) and puts the cursor there, where the page disables the button.
/// - A refusal is said in the server's words, above the part of the day.
/// - A product a food database gave with no serving has the AI asked for the usual one as the screen opens
///   (`Serving.asksForGuess`, POST …/serving-guess), with nothing over the screen; the serving line says so
///   meanwhile. A guess that comes starts an amount still empty at one serving of it (`Serving.afterGuess`);
///   no guess, a refusal or a failure leaves the screen as it was, as on the page.
/// - "Type the serving size", under the line on a serving not known or guessed, and "These numbers are
///   wrong", under the card, open "Fix the numbers" (`ProductEditView`); saved, the screen shows the
///   person's own numbers and keeps the amount as `Serving.afterServingChange` says.
/// - "Photograph the label", beside "Type the serving size" for a product with a barcode, opens the label
///   screen for it over this one (`LabelSheet`). Back there leaves this screen as it was; saved, the screen
///   starts again on the person's own numbers at one serving, as the page's `showProduct` starts it, and
///   the amount typed before is not kept. "Go to Settings" there closes it, then selects Settings; this
///   screen is as it was, the amount typed included, when Today is selected again.
/// - A food from a label with no barcode has "Check the numbers again" under the card instead of "These
///   numbers are wrong": back to the label's form, as it was (`onCheckAgain`).
struct ProductAmountView: View {
    let day: String
    /// The part of the day the food goes in, kept by the scan screen so it outlasts a step to the label's
    /// form and back, as the page's `state.slot` does.
    @Binding var slot: String?
    /// What the scan screen's overlay says while the meal is saved; while it shows, neither Back nor a
    /// swipe leaves the screen.
    @Binding var busy: String?
    let focus: FocusState<BarcodeView.Field?>.Binding
    /// Called once the food is added to the day.
    let onAdded: () -> Void
    /// "Check the numbers again", for a food from a label with no barcode: back to the label's form.
    let onCheckAgain: (() -> Void)?

    /// What is open over the screen: "Fix the numbers", or the label screen.
    nonisolated enum Sheet: Identifiable {
        case edit, label
        var id: Self { self }
    }

    @Environment(AppModel.self) private var model
    @Environment(\.goToSettings) private var goToSettings
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52
    /// The product as the server last gave it: from the lookup, with the AI's guess, or saved by "Fix the
    /// numbers".
    @State private var product: Product
    /// The AI is being asked for a serving (the page's `s.asking`). True from the first frame when it will
    /// be, as the page asks before it draws the screen.
    @State private var asking: Bool
    @State private var askedForGuess = false
    @State private var sheet: Sheet?
    /// "Go to Settings" was pressed in the sheet: Settings is selected once the sheet has closed.
    @State private var settingsAsked = false
    @State private var amount: Serving.Amount
    /// The field's text as typed. `amount.amount` is the same with a lone comma read as the point.
    @State private var shown: String
    @State private var selection: TextSelection?
    @State private var error: String?
    /// What "Add it" says under the field with no amount.
    @State private var held: Held<BarcodeView.Field>?

    init(
        product: Product, day: String, slot: Binding<String?>, busy: Binding<String?>, focus: FocusState<BarcodeView.Field?>.Binding,
        onAdded: @escaping () -> Void, onCheckAgain: (() -> Void)? = nil
    ) {
        _product = State(initialValue: product)
        _asking = State(initialValue: Serving.asksForGuess(product))
        self.day = day
        _slot = slot
        _busy = busy
        self.focus = focus
        self.onAdded = onAdded
        self.onCheckAgain = onCheckAgain
        let start = Serving.productStart(product)
        _amount = State(initialValue: start)
        _shown = State(initialValue: start.amount)
    }

    var body: some View {
        ProductCard(product: product, busy: $busy)
        Card {
            amountRow
            HeldLine(held, at: .amount)
            let unitNote = Serving.unitNote(product, amount.mode)
            if !unitNote.isEmpty {
                Text(unitNote)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !amount.note.isEmpty {
                Text(amount.note)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let servingLine = ProductAmount.servingLine(product, asking: asking) {
                Text(servingLine)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("amount-serving")
                // The page's `.row.wraprow`: side by side, one under the other where the row does not fit.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { servingButtons }
                    VStack(spacing: 12) { servingButtons }
                }
            }
            caloriesLines
            if let error {
                ErrorLine(error)
            }
            SlotChooser(slot: $slot)
            PrimaryButton(ProductAmount.addLabel(dayName: DayName.of(day, today: Days.localDay(Date())))) { add() }
        }
        .onChange(of: amount) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        .onChange(of: focus.wrappedValue) { _, now in
            guard now == .amount else { return }
            // The page's `onfocus: select()`. On the next turn of the main thread, once the field has put
            // its own cursor where it was tapped.
            Task { @MainActor in
                selection = TextSelection(range: shown.startIndex..<shown.endIndex)
            }
        }
        .sheet(item: $sheet, onDismiss: sheetClosed) { which in
            // Both are for a product with a barcode: a food from a label with none never offers them.
            if let barcode = product.barcode {
                switch which {
                case .edit:
                    ProductEditView(product: product, barcode: barcode) { before, saved in
                        took(saved, before: before)
                    }
                    .behindConsent("Close without saving") { sheet = nil }
                    .environment(model)
                case .label:
                    LabelSheet(barcode: barcode) { saved in restart(saved) }
                        .behindConsent("Close without saving") { sheet = nil }
                        .environment(model)
                        .environment(\.goToSettings, {
                            settingsAsked = true
                            sheet = nil
                        })
                }
            }
        }
        .task { await askForGuess() }
        .onChange(of: model.needsConsent) { _, asks in
            if !asks { Task { await askForGuess() } }
        }
        if product.barcode != nil {
            Button(ProductAmount.theseNumbersAreWrong) { openEdit() }
                .foregroundStyle(Theme.brand)
                .frame(minHeight: 44)
        } else if let onCheckAgain {
            Button(ProductAmount.checkTheNumbersAgain) {
                guard busy == nil else { return }
                focus.wrappedValue = nil
                onCheckAgain()
            }
            .foregroundStyle(Theme.brand)
            .frame(minHeight: 44)
        }
    }

    /// "Type the serving size", and for a product with a barcode "Photograph the label", each taking half
    /// the row.
    @ViewBuilder private var servingButtons: some View {
        WideButton(ProductAmount.typeTheServing) { openEdit() }
        if product.barcode != nil {
            WideButton(ProductAmount.photographTheLabel) { openLabel() }
        }
    }

    /// `.amountrow`: the amount and its unit side by side, one under the other at the largest text sizes.
    /// Side by side, the two boxes are as tall as each other: the menu's button is taller than a line of
    /// text, so each box fills the row's height.
    private var amountRow: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        return layout {
            LabelledField(label: ProductAmount.amountLabel) {
                // No placeholder, as the page's field has none: the name is above it.
                TextField(text: amountText, selection: $selection, prompt: Text(verbatim: "")) {
                    Text(ProductAmount.amountLabel)
                }
                .keyboardType(.decimalPad)
                .accessibilityLabel(ProductAmount.amountLabel)
                .accessibilityIdentifier("amount-field")
                .focused(focus, equals: .amount)
                .frame(maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            LabelledField(label: ProductAmount.countedIn) {
                Picker(ProductAmount.countedIn, selection: unit) {
                    ForEach(Serving.unitChoices(product), id: \.value) { choice in
                        Text(choice.label).tag(choice.value)
                    }
                }
                .pickerStyle(.menu)
                .tint(Theme.ink)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .accessibilityIdentifier("amount-unit")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The calories, large, and the grams and macros under them; or, with no amount, what to do, which
    /// gives way to the sentence under the field once "Add it" has said it.
    @ViewBuilder private var caloriesLines: some View {
        if let eaten = Serving.eaten(product, amount) {
            Text("\(Text(wholeNumber(eaten.calories)).font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(" kcal").font(.title3).foregroundStyle(Theme.muted))")
                .accessibilityIdentifier("amount-kcal")
            Text(Serving.eatenLine(product, eaten))
                .font(.title3)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("amount-detail")
        } else if held == nil {
            Text(ProductAmount.enterAmount)
                .font(.title3)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("amount-kcal")
        }
    }

    /// The field: what is typed is the amount, with a lone comma read as the point (`typeAmount`). Only a
    /// change is typing, as only an `input` event is on the page: the exact grams of a unit change stay
    /// until the text changes.
    private var amountText: Binding<String> {
        Binding(get: { shown }, set: { text in
            guard text != shown else { return }
            shown = text
            amount = ProductAmount.typed(amount, text)
        })
    }

    /// The unit: a change converts the amount (`switchUnit`), as the page's `onchange` does.
    private var unit: Binding<Serving.Mode> {
        Binding(get: { amount.mode }, set: { mode in
            guard mode != amount.mode else { return }
            amount = Serving.switchUnit(product, amount, to: mode)
            // A selection in the old text is no place in the new one.
            selection = nil
            shown = amount.amount
        })
    }

    /// "Type the serving size" and "These numbers are wrong" (`openEdit`): "Fix the numbers", filled from the
    /// product, with the keyboard put away and the screen's refusal cleared, as the page clears it.
    private func openEdit() {
        guard busy == nil else { return }
        focus.wrappedValue = nil
        error = nil
        sheet = .edit
    }

    /// "Photograph the label": the label screen for this product's barcode, over this screen, which keeps
    /// the amount for Back. The screen's refusal is cleared, as the page's Back from there clears it.
    private func openLabel() {
        guard busy == nil else { return }
        focus.wrappedValue = nil
        error = nil
        sheet = .label
    }

    /// A tab selected under a sheet is shown behind it, so Settings waits until the sheet has gone.
    private func sheetClosed() {
        guard settingsAsked else { return }
        settingsAsked = false
        goToSettings()
    }

    /// The label saved: the screen starts again on the person's own numbers (`showProduct`), at one serving,
    /// with the amount typed before not kept. Their own numbers never have the AI asked for a serving.
    private func restart(_ saved: Product) {
        product = saved
        asking = false
        error = nil
        show(Serving.productStart(saved))
    }

    /// The numbers saved: the person's own row from now on. Grams and ounces typed stay as typed, a count of
    /// servings stays and its grams follow (the note says so), and a serving just given starts an empty
    /// amount at one (`Serving.afterServingChange`, from the product the form was for).
    private func took(_ saved: Product, before: Product) {
        let next = Serving.afterServingChange(before: before, product: saved, amount)
        product = saved
        show(next)
    }

    /// The AI's guess at a serving (`askServingGuess`), asked once, as the screen opens, for a product
    /// `Serving.asksForGuess` names. Its answer is taken only while this screen is open; no guess, a
    /// refusal or a failure leaves it as it was, saying nothing, as the page does. Opened behind "Before you go
    /// on" (the product was being looked up when it came up), the screen waits: it is an AI use, and asked for
    /// once the person agrees.
    private func askForGuess() async {
        guard !askedForGuess, !model.needsConsent else { return }
        askedForGuess = true
        guard asking, let barcode = product.barcode else { return }
        let answer = try? await model.api.askServingGuess(barcode)
        // Gone from the screen before the answer, which is not taken: the screen asks again should it come back.
        guard !Task.isCancelled else {
            askedForGuess = false
            return
        }
        asking = false
        guard let answer else { return }
        let next = Serving.afterGuess(product, amount, answer: answer)
        product = next.product
        show(next.amount)
    }

    /// The amount as worked out again, with its text in the field when that changed (a lone comma typed
    /// stays as typed otherwise).
    private func show(_ next: Serving.Amount) {
        if next.amount != amount.amount {
            // A selection in the old text is no place in the new one.
            selection = nil
            shown = next.amount
        }
        amount = next
    }

    /// "Add it": the food as a meal of its own on the day, then Today. With no amount, nothing is sent, why
    /// is said under the field and the cursor goes there. iOS is asked for time to finish should the person
    /// switch apps, as a save in the editor does: tried again, it would add the food twice.
    private func add() {
        guard busy == nil else { return }
        guard let body = ProductAmount.body(product, amount, day: day, slot: slot ?? Slots.slotForTime(Date())) else {
            held = Held(.amount, ProductAmount.words(held: amount))
            focus.wrappedValue = .amount
            return
        }
        focus.wrappedValue = nil
        error = nil
        busy = "Saving…"
        Task {
            do {
                _ = try await withTimeInTheBackground("Save a meal") { try await model.api.saveMeal(id: nil, body) }
                busy = nil
                onAdded()
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }
}
