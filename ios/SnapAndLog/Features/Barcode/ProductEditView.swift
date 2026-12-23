import SnapLogCore
import SwiftUI

/// "Fix the numbers": `viewProductEdit` in public/app.js, with its words (`ProductEditForm`), opened over the
/// amount screen by "These numbers are wrong" or "Type the serving size". The product's name, brand, unit,
/// numbers in 100 g (or ml) and serving are typed as on the package; Save my numbers keeps them as this
/// person's own (PUT /api/foods/barcode/:code) behind the busy screen, closes the form, and the amount
/// screen shows the answer.
///
/// - The page draws the form in the amount screen's place; the app shows it as a sheet over it, so the scan
///   screen's title and Back stay as they are. Back closes it keeping nothing typed, as the page's "‹ Back"
///   does. A swipe down closes it only while nothing in it differs from how it opened
///   (`ProductEditForm.differs`), so a slip of the thumb loses nothing typed. While the numbers are being
///   saved, neither closes it.
/// - What Safari checks first is checked as Safari does (`ProductEditForm.check`): a required field left
///   empty sends nothing, is said under it and takes the cursor; Safari's words for a number it refuses
///   are said in the form, with the cursor in that field. The page's own check on the numbers, and the
///   server's refusal, are said in the form too, which stays as typed.
/// - A number field selects what it holds when it gains the cursor, as the page's `NUMBER_INPUT` does.
struct ProductEditView: View {
    let product: Product
    let barcode: String
    /// Called with the product the form was for and the server's answer, once the numbers are saved.
    let onSaved: (_ before: Product, _ saved: Product) -> Void

    /// The field with the cursor.
    nonisolated enum Field: Hashable {
        case name, brand, kcal, protein, carbs, fat, servingG, printed

        init(_ field: ProductEditForm.Field) {
            switch field {
            case .name: self = .name
            case .kcal: self = .kcal
            case .protein: self = .protein
            case .carbs: self = .carbs
            case .fat: self = .fat
            case .servingG: self = .servingG
            }
        }
    }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var form: ProductEditForm
    /// The empty field that holds Save back, until the next press or a change to the form.
    @State private var held: Held<ProductEditForm.Field>?
    /// The form as it opened, to know whether a swipe down would lose anything.
    private let opened: ProductEditForm
    /// What the overlay says while the numbers are being saved; nil when they are not.
    @State private var busy: String?
    /// Each number field's selection, set to the whole of it when it gains the cursor.
    @State private var selections: [Field: TextSelection] = [:]
    @FocusState private var focus: Field?

    init(product: Product, barcode: String, onSaved: @escaping (_ before: Product, _ saved: Product) -> Void) {
        self.product = product
        self.barcode = barcode
        self.onSaved = onSaved
        opened = ProductEditForm(product)
        _form = State(initialValue: opened)
    }

    var body: some View {
        NavigationStack {
            Page {
                Text(ProductEditForm.intro)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                Card {
                    textField(ProductEditForm.nameLabel, nameText, .name, id: "fix-name")
                    HeldLine(held, at: .name)
                    textField(ProductEditForm.brandLabel, brandText, .brand, id: "fix-brand")
                    LabelledField(label: ProductEditForm.measuredIn) {
                        Picker(ProductEditForm.measuredIn, selection: $form.unit) {
                            ForEach(ProductEditForm.units, id: \.value) { choice in
                                Text(choice.label).tag(choice.value)
                            }
                        }
                        .pickerStyle(.menu)
                        .tint(Theme.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("fix-unit")
                    }
                    Text(form.per100)
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink)
                    numbers
                    HeldLine(held, at: .kcal)
                    HeldLine(held, at: .protein)
                    HeldLine(held, at: .carbs)
                    HeldLine(held, at: .fat)
                    servingRow
                    if let error = form.error {
                        ErrorLine(error)
                    }
                    PrimaryButton(ProductEditForm.save) { save() }
                }
            }
            .navigationTitle(ProductEditForm.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if busy == nil {
                        Button(ProductEditForm.back) { dismiss() }
                    }
                }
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
        }
        .onChange(of: form.typed) { held = nil }
        .dropsRefusal(for: held) { _ in form.error = nil }
        .interactiveDismissDisabled(busy != nil || form.differs(from: opened))
        // Return in a text field sends the form, as Enter does in the page's.
        .onSubmit { save() }
        .onChange(of: focus) { _, now in
            guard let now, numberText(now) != nil else { return }
            // The page's `onfocus: select()`. On the next turn of the main thread, once the field has put
            // its own cursor where it was tapped.
            Task { @MainActor in
                guard let text = numberText(now) else { return }
                selections[now] = TextSelection(range: text.startIndex..<text.endIndex)
            }
        }
    }

    /// The four numbers in 100 g (or ml): four across, as the page's `.nums`, two across at the largest
    /// text sizes. Each field's foot is on one line when a name above it takes two.
    private var numbers: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .bottom), count: typeSize.isAccessibilitySize ? 2 : 4)
        return LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
            numberField(ProductEditForm.kcalLabel, $form.kcal, .kcal, id: "fix-kcal", centred: true)
            numberField(ProductEditForm.proteinLabel, $form.protein, .protein, id: "fix-protein", centred: true)
            numberField(ProductEditForm.carbsLabel, $form.carbs, .carbs, id: "fix-carbs", centred: true)
            numberField(ProductEditForm.fatLabel, $form.fat, .fat, id: "fix-fat", centred: true)
        }
    }

    /// One serving and the serving as printed, side by side, one under the other at the largest text sizes.
    private var servingRow: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
        return layout {
            numberField(form.servingLabel, $form.servingG, .servingG, id: "fix-serving", centred: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            textField(ProductEditForm.printedLabel, printedText, .printed, id: "fix-printed", prompt: ProductEditForm.printedPlaceholder)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The form's three fields of text, each kept to the page's `maxlength` (`ProductEditForm.limited`).
    private var nameText: Binding<String> {
        Binding(get: { form.name }, set: { form.name = ProductEditForm.limited($0) })
    }

    private var brandText: Binding<String> {
        Binding(get: { form.brand }, set: { form.brand = ProductEditForm.limited($0) })
    }

    private var printedText: Binding<String> {
        Binding(get: { form.servingText }, set: { form.servingText = ProductEditForm.limited($0) })
    }

    /// A text field of the form, with no placeholder but the printed serving's, as on the page.
    private func textField(_ label: String, _ text: Binding<String>, _ field: Field, id: String, prompt: String = "") -> some View {
        FormTextField(label, text: text, field: field, focus: $focus, id: id, prompt: prompt)
    }

    /// A number field of the form (`NUMBER_INPUT`), with what it holds selected when it gains the cursor.
    private func numberField(_ label: String, _ text: Binding<String>, _ field: Field, id: String, centred: Bool) -> some View {
        FormNumberField(
            label, text: text, selection: Binding(get: { selections[field] }, set: { selections[field] = $0 }), field: field,
            focus: $focus, id: id, centred: centred
        )
    }

    /// What a number field holds; nil for a field of text.
    private func numberText(_ field: Field) -> String? {
        switch field {
        case .kcal: form.kcal
        case .protein: form.protein
        case .carbs: form.carbs
        case .fat: form.fat
        case .servingG: form.servingG
        case .name, .brand, .printed: nil
        }
    }

    /// Save my numbers (`save` in `viewProductEdit`): what Safari checks of the form first, then the page's
    /// check on the numbers, then PUT under "Saving…". Saved, the amount screen takes the answer and the
    /// form closes; refused, the server's words are said in the form, which stays as typed. iOS is asked
    /// for time to finish should the person switch apps, as for every save.
    private func save() {
        guard busy == nil else { return }
        let before = product
        let body: ProductEditBody
        held = nil
        switch form.check(for: before) {
        case .missing(let field):
            held = Held(field, ProductEditForm.words(missing: field, unit: form.unit))
            focus = Field(field)
            return
        case .refused(let words, let field):
            form.error = words
            // The page draws the form again, which takes the cursor from it; Safari's words are a field's.
            focus = field.map(Field.init)
            return
        case .send(let checked):
            body = checked
        }
        focus = nil
        form.error = nil
        busy = ProductEditForm.saving
        Task {
            do {
                let saved = try await withTimeInTheBackground("Save my numbers") {
                    try await model.api.saveProductNumbers(barcode, body)
                }
                busy = nil
                onSaved(before, saved)
                dismiss()
            } catch {
                busy = nil
                form.error = APIError.message(for: error)
            }
        }
    }
}
