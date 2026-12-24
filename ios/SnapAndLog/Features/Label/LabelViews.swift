import SnapLogCore
import SwiftUI
import UIKit

/// The label screen's two steps: its photos (`LabelPhotosView`) and its form (`LabelFormView`), the page's
/// `viewLabel` and `viewLabelForm` with their words (`LabelScreen`, `LabelForm`). The screen that shows them
/// keeps what they hold (`LabelDraft`) and says where a save leads: "Scan a barcode" in its own place
/// (BarcodeView), or the sheet over the amount screen (`LabelSheet`).

/// What the label screen holds while it is open: the two photos, the form once it is shown, and the photo
/// step's failure line. Kept by the screen that shows it, so the photos outlast the form's Back and the form
/// outlasts "Food from a label" and its way back, as the page's `state.label` does.
struct LabelDraft {
    var label: LabelPhoto?
    var front: LabelPhoto?
    var form: LabelForm?
    /// What the photo step says where the page says `state.error`: the server's words for a lookup not
    /// made, a read refused, or a photo the phone could not use.
    var error: String?

    init(error: String? = nil) {
        self.error = error
    }

    /// A photo chosen or the form shown: what a swipe down on the sheet would throw away.
    var hasSomethingToLose: Bool { label != nil || front != nil || form != nil }
}

/// A photo of the label or of the front: the AI's copy, which is sent (`addLabelPhoto` keeps only that
/// one), and the picture shown, read from it once.
struct LabelPhoto {
    let photo: ShrunkPhoto
    let preview: UIImage?

    init(_ photo: ShrunkPhoto) {
        self.photo = photo
        preview = UIImage(data: photo.forAI.data)
    }
}

/// The label form's fields that take the cursor, from the top.
nonisolated enum LabelField: Hashable {
    case name, brand, printed, servingAmount, calories, protein, carbs, fat

    init(_ field: LabelForm.Field) {
        switch field {
        case .name: self = .name
        case .servingAmount: self = .servingAmount
        case .calories: self = .calories
        case .protein: self = .protein
        case .carbs: self = .carbs
        case .fat: self = .fat
        }
    }
}

// MARK: The photos

/// The label screen's first step (`viewLabel` without its form): why the screen is shown, the two photos'
/// cards (or why the AI is not offered, in their place), "Read the label with AI" and what is left, the way
/// to type the label in, and where the page offers it, "No label?".
///
/// - "Read the label with AI" is never greyed out: with no photo of the label it says what is missing, in
///   the server's words. While the read is out the screen is covered.
/// - The read is refused in the server's words, or in the AI's when the photo shows no label; the photos
///   stay, to be changed or sent again.
struct LabelPhotosView: View {
    let screen: LabelScreen
    @Binding var draft: LabelDraft
    /// The screen's busy overlay: what it says while the read is out.
    @Binding var busy: String?
    /// "No label?" and the other way to log the food, where the screen came from.
    var noLabel = LabelScreen.noLabel
    /// Back there.
    let onNoLabel: () -> Void

    @Environment(AppModel.self) private var model

    /// Which of the two photos a card is for.
    private enum Which {
        case label, front
    }

    private var offer: LogFood.AI {
        model.user.map(LogFood.ai(for:)) ?? .estimate(leftLine: nil)
    }

    var body: some View {
        ForEach(Array(screen.paragraphs.enumerated()), id: \.offset) { _, paragraph in
            Text(paragraph)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        switch offer {
        case .needsEmail, .out:
            AINotice(offer: offer)
        case .estimate:
            photoCard(.label)
            photoCard(.front)
        }
        if let error = draft.error {
            ErrorLine(error)
                .accessibilityIdentifier("label-error")
        }
        if case .estimate(let leftLine) = offer {
            PrimaryButton(LabelScreen.read) { read() }
            if let leftLine {
                Text(leftLine)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity)
            }
        }
        LinkButton(LabelScreen.typeItIn) { typeItIn() }
        if screen.offersNoLabel {
            LinkButton(noLabel) {
                guard busy == nil else { return }
                onNoLabel()
            }
        }
    }

    /// `photoCard(which, title, hint)`: the card's title and hint, then the photo with "Change photo" and
    /// "Remove", or "Add a photo".
    private func photoCard(_ which: Which) -> some View {
        let (title, hint, name) = which == .label
            ? (LabelScreen.labelTitle, LabelScreen.labelHint, "label")
            : (LabelScreen.frontTitle, LabelScreen.frontHint, "front")
        let photo = which == .label ? draft.label : draft.front
        return Card {
            Text(title)
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(hint)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let photo {
                if let preview = photo.preview {
                    Image(uiImage: preview)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .frame(maxWidth: .infinity, maxHeight: 320)
                        .accessibilityLabel(title)
                        .accessibilityIdentifier("label-photo-\(name)")
                }
                // The page's row: "Change photo" takes the room, "Remove" is as wide as its word.
                HStack(spacing: 8) {
                    PhotoPicker(id: "label-pick-\(name)") { picked($0, which) } label: {
                        PhotoRowButton(LabelScreen.changePhoto, ink: Theme.ink, wide: true)
                    }
                    Button {
                        set(which, nil)
                    } label: {
                        PhotoRowButton(LabelScreen.remove, ink: Theme.warn, wide: false)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(which == .label ? "Remove the photo of the label" : "Remove the photo of the front")
                    .accessibilityIdentifier("label-remove-\(name)")
                }
                .fixedSize(horizontal: false, vertical: true)
            } else {
                PhotoPicker(id: "label-pick-\(name)") { picked($0, which) } label: {
                    PhotoRowButton(LabelScreen.addPhoto, ink: Theme.ink, wide: true)
                }
            }
        }
    }

    private func set(_ which: Which, _ photo: LabelPhoto?) {
        guard busy == nil else { return }
        switch which {
        case .label: draft.label = photo
        case .front: draft.front = photo
        }
    }

    private func picked(_ outcome: Result<ShrunkPhoto, PhotoProblem>, _ which: Which) {
        switch outcome {
        case .success(let shrunk):
            // The page's `run` clears the line before it prepares the photo.
            draft.error = nil
            set(which, LabelPhoto(shrunk))
        case .failure(let problem):
            draft.error = problem.message
        }
    }

    /// `read`: the photos to the AI under "Reading the label…"; its read opens the form, filled.
    private func read() {
        guard busy == nil else { return }
        guard let label = draft.label else {
            draft.error = LabelScreen.needsPhoto
            return
        }
        draft.error = nil
        let request = LabelRequest(barcode: screen.barcode, label: label.photo.forAI.dataURL, front: draft.front?.photo.forAI.dataURL)
        busy = LabelScreen.reading
        Task {
            do {
                let answer = try await withTimeInTheBackground("Read a label") { try await model.api.readLabel(request) }
                busy = nil
                if let refusal = answer.label.refusal {
                    draft.error = refusal
                } else {
                    draft.form = LabelForm(answer.label)
                }
            } catch {
                busy = nil
                draft.error = APIError.message(for: error)
            }
        }
    }

    /// "Skip the AI and type the label in myself": the form, empty.
    private func typeItIn() {
        guard busy == nil else { return }
        draft.error = nil
        draft.form = LabelForm()
    }
}

// MARK: The form

/// "Check the label" (`viewLabelForm`): the line telling the person to check every number, the AI's notes,
/// and the form of one serving's numbers. Its button saves the product under its barcode (PUT
/// /api/foods/barcode/:code, under "Saving…") or, with none, goes on to how much was eaten with nothing
/// saved; either way `onDone` is given the food.
///
/// - What Safari checks first is checked as Safari does (`LabelForm.check`): a required field left empty
///   sends nothing, is said under it and takes the cursor; Safari's words for a number it refuses, the
///   page's own checks and the server's refusal are said in the form, which stays as typed.
/// - A number field selects what it holds when it gains the cursor, as the page's `NUMBER_INPUT` does.
struct LabelFormView: View {
    /// The barcode the numbers are kept under, or nil for a food with none.
    let barcode: String?
    @Binding var form: LabelForm
    @Binding var busy: String?
    let focus: FocusState<BarcodeView.Field?>.Binding
    /// The product as the server kept it, or the food with no barcode.
    let onDone: (Product) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Each number field's selection, set to the whole of it when it gains the cursor.
    @State private var selections: [LabelField: TextSelection] = [:]
    /// The empty field that holds the button back, until the next press or a change to the form.
    @State private var held: Held<LabelForm.Field>?

    var body: some View {
        Text(LabelForm.checkLine)
            .font(.title3.weight(.semibold))
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
        if !form.notes.isEmpty {
            Text(form.notes)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("label-notes")
        }
        Card {
            textField(LabelForm.nameLabel, limited(\.name), .name, id: "label-name", prompt: LabelForm.namePlaceholder)
            HeldLine(held, at: .name)
            textField(LabelForm.brandLabel, limited(\.brand), .brand, id: "label-brand")
            textField(LabelForm.printedLabel, limited(\.servingText), .printed, id: "label-printed", prompt: LabelForm.printedPlaceholder)
            servingRow
            HeldLine(held, at: .servingAmount)
            Text(LabelForm.perServing)
                .font(.subheadline)
                .foregroundStyle(Theme.ink)
            numbers
            HeldLine(held, at: .calories)
            HeldLine(held, at: .protein)
            HeldLine(held, at: .carbs)
            HeldLine(held, at: .fat)
            if let error = form.error {
                ErrorLine(error)
            }
            PrimaryButton(LabelForm.save(barcode: barcode)) { save() }
        }
        // Return in a text field sends the form, as Enter does in the page's.
        .onSubmit { save() }
        .onChange(of: form.typed) { held = nil }
        .dropsRefusal(for: held) { _ in form.error = nil }
        .onChange(of: focus.wrappedValue) { _, now in
            guard case .label(let field)? = now, numberText(field) != nil else { return }
            // The page's `onfocus: select()`. On the next turn of the main thread, once the field has put
            // its own cursor where it was tapped.
            Task { @MainActor in
                guard let text = numberText(field) else { return }
                selections[field] = TextSelection(range: text.startIndex..<text.endIndex)
            }
        }
    }

    /// "One serving is" and "measured in" side by side, one under the other at the largest text sizes.
    /// Side by side, the two boxes are as tall as each other, as on the amount screen: the menu's button is
    /// taller than a line of text, so each box fills the row's height.
    private var servingRow: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
        return layout {
            numberField(LabelForm.amountLabel, $form.servingAmount, .servingAmount, id: "label-amount", centred: false, fillsHeight: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            LabelledField(label: LabelForm.unitLabel) {
                Picker(LabelForm.unitLabel, selection: $form.servingUnit) {
                    ForEach(LabelForm.units, id: \.value) { choice in
                        Text(choice.label).tag(choice.value)
                    }
                }
                .pickerStyle(.menu)
                .tint(Theme.ink)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .accessibilityIdentifier("label-unit")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The four numbers in one serving: four across, as the page's `.nums`, two across at the largest text
    /// sizes.
    private var numbers: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .bottom), count: typeSize.isAccessibilitySize ? 2 : 4)
        return LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
            numberField(LabelForm.kcalLabel, $form.calories, .calories, id: "label-kcal", centred: true)
            numberField(LabelForm.proteinLabel, $form.protein, .protein, id: "label-protein", centred: true)
            numberField(LabelForm.carbsLabel, $form.carbs, .carbs, id: "label-carbs", centred: true)
            numberField(LabelForm.fatLabel, $form.fat, .fat, id: "label-fat", centred: true)
        }
    }

    /// A field of text, kept to the page's `maxlength="120"` (`ProductEditForm.limited`).
    private func limited(_ path: WritableKeyPath<LabelForm, String>) -> Binding<String> {
        Binding(get: { form[keyPath: path] }, set: { form[keyPath: path] = ProductEditForm.limited($0) })
    }

    private func textField(_ label: String, _ text: Binding<String>, _ field: LabelField, id: String, prompt: String = "") -> some View {
        FormTextField(label, text: text, field: BarcodeView.Field.label(field), focus: focus, id: id, prompt: prompt)
    }

    private func numberField(
        _ label: String, _ text: Binding<String>, _ field: LabelField, id: String, centred: Bool, fillsHeight: Bool = false
    ) -> some View {
        FormNumberField(
            label, text: text, selection: Binding(get: { selections[field] }, set: { selections[field] = $0 }),
            field: BarcodeView.Field.label(field), focus: focus, id: id, centred: centred, fillsHeight: fillsHeight
        )
    }

    /// What a number field holds; nil for a field of text.
    private func numberText(_ field: LabelField) -> String? {
        switch field {
        case .servingAmount: form.servingAmount
        case .calories: form.calories
        case .protein: form.protein
        case .carbs: form.carbs
        case .fat: form.fat
        case .name, .brand, .printed: nil
        }
    }

    /// The form's button (`save` in `viewLabelForm`): what Safari checks first, then the page's checks; then
    /// with a barcode PUT under "Saving…" (iOS is asked for time to finish should the person switch apps, as
    /// for every save), and with none, the food at once.
    private func save() {
        guard busy == nil else { return }
        held = nil
        switch form.check(barcode: barcode) {
        case .missing(let field):
            held = Held(field, LabelForm.words(missing: field, unit: form.servingUnit))
            focus.wrappedValue = .label(LabelField(field))
        case .refused(let words, let field):
            form.error = words
            // The page draws the form again, which takes the cursor from it; Safari's words are a field's.
            focus.wrappedValue = field.map { .label(LabelField($0)) }
        case .food(let food):
            focus.wrappedValue = nil
            form.error = nil
            onDone(food)
        case .save(let body):
            guard let barcode else { return }
            focus.wrappedValue = nil
            form.error = nil
            busy = LabelForm.saving
            Task {
                do {
                    let saved = try await withTimeInTheBackground("Save a label") {
                        try await model.api.saveProductNumbers(barcode, body)
                    }
                    busy = nil
                    onDone(saved)
                } catch {
                    busy = nil
                    form.error = APIError.message(for: error)
                }
            }
        }
    }
}

// MARK: The sheet over the amount screen

/// "Photograph the label" on the amount screen of a product with no serving size known: the label screen
/// for its barcode (`LabelScreen.Why.noServing`), as a sheet over the amount screen, as "Fix the numbers" is.
/// Back on the photos closes it, and the amount screen is as it was, as the page's Back returns to that
/// product (`labelBackView`); Back on the form returns to the photos. Saved, the sheet closes and the amount
/// screen starts again on the person's own numbers.
///
/// A swipe down closes it only while nothing in it would be lost: no photo chosen and the form not shown.
/// While the read or the save is out, nothing closes it.
struct LabelSheet: View {
    let barcode: String
    /// Called with the product as the server kept it.
    let onSaved: (Product) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var draft = LabelDraft()
    @State private var busy: String?
    @FocusState private var focus: BarcodeView.Field?

    private var screen: LabelScreen { LabelScreen(.noServing(barcode: barcode)) }

    var body: some View {
        NavigationStack {
            Page {
                if draft.form != nil {
                    LabelFormView(barcode: barcode, form: formBinding, busy: $busy, focus: $focus) { saved in
                        onSaved(saved)
                        dismiss()
                    }
                } else {
                    LabelPhotosView(screen: screen, draft: $draft, busy: $busy) {}
                }
            }
            .navigationTitle(draft.form == nil ? screen.title : LabelForm.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if busy == nil {
                        Button(LabelForm.back) { back() }
                            .accessibilityIdentifier("label-sheet-back")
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
        .interactiveDismissDisabled(busy != nil || draft.hasSomethingToLose)
    }

    private var formBinding: Binding<LabelForm> {
        Binding(get: { draft.form ?? LabelForm() }, set: { draft.form = $0 })
    }

    /// The page's "‹ Back": from the form to the photos, which stay; from the photos, back to the product.
    private func back() {
        guard busy == nil else { return }
        if draft.form != nil {
            focus = nil
            draft.form = nil
            draft.error = nil
        } else {
            dismiss()
        }
    }
}
