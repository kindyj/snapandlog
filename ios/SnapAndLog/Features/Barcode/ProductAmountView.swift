import SnapLogCore
import SwiftUI

/// "Scanned food": the product's card, then "How much you ate", the amount card of `viewProduct` in
/// public/app.js with its words (`ProductAmount`). The amount is typed in the unit chosen (servings, the
/// label's own unit, grams or millilitres, ounces), the calories and macros follow it as it is typed, and
/// "Add it to today" saves the food to the day as a meal of its own (POST /api/meals), then closes back to
/// Today, as the page does.
///
/// - The field starts at one serving, or empty when no serving is known (`Serving.productStart`). As the
///   page's field does, it selects what it holds when it gains the cursor, so typing replaces it.
/// - A lone comma typed is the decimal point (`ProductAmount.typed`).
/// - A change of unit converts the amount and keeps the grams behind it (`Serving.switchUnit`).
/// - "Add it" with no amount sends nothing and puts the cursor in the field, where the page disables it.
/// - A refusal is said in the server's words, above the part of the day.
/// - Not here until C3 and C4: asking the AI for a serving the product lacks, "Type the serving size",
///   "Photograph the label", and "These numbers are wrong".
struct ProductAmountView: View {
    let product: Product
    let day: String
    /// What the scan screen's overlay says while the meal is saved; while it shows, neither Back nor a
    /// swipe leaves the screen.
    @Binding var busy: String?
    let focus: FocusState<BarcodeView.Field?>.Binding
    /// Called once the food is added to the day.
    let onAdded: () -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52
    @State private var amount: Serving.Amount
    /// The field's text as typed. `amount.amount` is the same with a lone comma read as the point.
    @State private var shown: String
    @State private var selection: TextSelection?
    @State private var slot: String?
    @State private var error: String?

    /// `slot` is the Log screen's part of the day, or nil for the one the clock says (`entrySlot`).
    init(
        product: Product, day: String, slot: String?, busy: Binding<String?>, focus: FocusState<BarcodeView.Field?>.Binding,
        onAdded: @escaping () -> Void
    ) {
        self.product = product
        self.day = day
        _busy = busy
        self.focus = focus
        self.onAdded = onAdded
        let start = Serving.productStart(product)
        _amount = State(initialValue: start)
        _shown = State(initialValue: start.amount)
        _slot = State(initialValue: slot ?? Slots.slotForTime(Date()))
    }

    var body: some View {
        ProductCard(product: product)
        Card {
            amountRow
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
            if let servingLine = ProductAmount.servingLine(product) {
                Text(servingLine)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("amount-serving")
            }
            caloriesLines
            if let error {
                ErrorLine(error)
            }
            SlotChooser(slot: $slot)
            PrimaryButton(ProductAmount.addLabel(dayName: DayName.of(day, today: Days.localDay(Date())))) { add() }
        }
        .onChange(of: focus.wrappedValue) { _, now in
            guard now == .amount else { return }
            // The page's `onfocus: select()`. On the next turn of the main thread, once the field has put
            // its own cursor where it was tapped.
            Task { @MainActor in
                selection = TextSelection(range: shown.startIndex..<shown.endIndex)
            }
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

    /// The calories, large, and the grams and macros under them; or, with no amount, what to do.
    @ViewBuilder private var caloriesLines: some View {
        if let eaten = Serving.eaten(product, amount) {
            Text("\(Text(wholeNumber(eaten.calories)).font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(" kcal").font(.title3).foregroundStyle(Theme.muted))")
                .accessibilityIdentifier("amount-kcal")
            Text(Serving.eatenLine(product, eaten))
                .font(.title3)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("amount-detail")
        } else {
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

    /// "Add it": the food as a meal of its own on the day, then Today. With no amount, nothing is sent and
    /// the cursor goes to the field. iOS is asked for time to finish should the person switch apps, as a
    /// save in the editor does: tried again, it would add the food twice.
    private func add() {
        guard busy == nil else { return }
        guard let body = ProductAmount.body(product, amount, day: day, slot: slot ?? Slots.slotForTime(Date())) else {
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
