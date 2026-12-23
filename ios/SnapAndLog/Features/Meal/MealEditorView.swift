import SnapLogCore
import SwiftUI
import UIKit

/// The meal editor: `viewMeal` in public/app.js, with its words. One screen over a `MealDraft`, for a
/// saved meal ("Edit meal", saved with PUT, and "Delete meal") and for a new one ("Check the estimate"
/// or "New meal", saved with POST): the part of the day, the name, the note, and each food with its
/// numbers, the totals kept up to date as they are typed.
///
/// Save sends `MealDraft.body()`; with no food named it says "Add at least one food with a name." and
/// sends nothing. A refusal is shown in the server's words, above Save. Either way `onFinished` is called
/// and Today loads the day again.
///
/// One difference from the page, on purpose: "Delete meal" asks first ("Delete this meal?"), where the
/// page deletes at once. Decided by the coordinator of #31 on 2026-12-08, after the review of #325: on a
/// phone the button sits just under Save, and a mis-tap would lose the meal and its photo for good. Josh
/// may overturn it.
///
/// Two more, on purpose, for what a phone makes easy to lose (the review of #326):
/// - Leaving with something to lose asks first (`MealDraft.discardQuestion`): an unsaved estimate
///   always, a new meal or a saved one once it differs from how it opened. "Discard" leaves, "Keep
///   editing" stays. The page's Back asks nothing. While the question applies, the system's Back is
///   replaced by one that asks, and the swipe back is off (`SwipeBackLock`): SwiftUI cannot ask before
///   a swipe. While saving or deleting, nothing leaves the screen.
/// - Save and Delete ask iOS to keep the app running until the answer comes, should the person switch
///   apps meanwhile (`withTimeInTheBackground`).
///
/// The meal's photo is shown whole. An unsaved estimate's is the copy the AI was sent (`MealDraft.image`);
/// a saved meal's is fetched (`SavedMealPhoto`), and so is the photo a meal logged again copies
/// (`thumbFrom`). A new meal says which day it will be saved to when that is not the phone's today (`SavingToDay`).
///
/// A saved meal has "Log this again in a different amount" under its foods, which opens "Log it again" in
/// this screen's place on the foods as they are here (`AgainPick(editing:)`), without asking, as the page
/// does: what was changed here and not saved goes with them, and the saved meal stays as it was.
///
/// An unsaved estimate has the weight of the food under its words, and "Ask the AI again", which sends the
/// same photo with the words and the weight as they are now (`MealDraft.askAgain()`). The new estimate
/// takes the place of the old one, the name and the foods with it; a refusal, shown above Save in the
/// server's words, leaves everything as it was. Each asking is an AI use, as on the page, and as on the
/// page the editor does not say how many are left.
///
/// Not here yet: the admins' comparison of models.
struct MealEditorView: View {
    /// Called once the meal is saved or deleted, with what Today then says: `MealSaved.notice` after a
    /// save, nil after a delete.
    let onFinished: (String?) -> Void
    /// "Log this again in a different amount": "Log it again" on this meal, in this screen's place.
    let onLogAgain: (AgainPick) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    /// The draft as the editor opened it, to tell whether leaving would lose anything.
    private let opened: MealDraft
    @State private var draft: MealDraft
    /// An unsaved estimate's photo, read once from the draft's JPEG.
    @State private var newPhoto: UIImage?
    @State private var error: String?
    /// What the overlay says while a request is out ("Saving…", "Deleting…", "Estimating again…"); nil when none is.
    @State private var busy: String?
    /// "Delete meal" was pressed: the question is up.
    @State private var confirmingDelete = false
    /// Back was pressed with something to lose: the question is up.
    @State private var confirmingDiscard = false
    /// The phone's date, looked at again each time the app comes to the front.
    @State private var today = Days.localDay(Date())
    @FocusState private var focus: Field?

    /// The field with the keyboard.
    nonisolated enum Field: Hashable {
        case title, note, weight
        case food(UUID, Part)
    }

    /// One of a food's fields.
    nonisolated enum Part: Hashable {
        case name, portion, grams, calories, protein, carbs, fat
    }

    init(draft: MealDraft, onFinished: @escaping (String?) -> Void, onLogAgain: @escaping (AgainPick) -> Void) {
        opened = draft
        _draft = State(initialValue: draft)
        _newPhoto = State(initialValue: draft.image.flatMap { UIImage(data: $0) })
        self.onFinished = onFinished
        self.onLogAgain = onLogAgain
    }

    /// What Back asks before leaving, or nil when nothing would be lost.
    private var discardQuestion: String? {
        draft.discardQuestion(opened: opened)
    }

    /// The system's Back and the swipe back are held: while a request is out, or while leaving would
    /// lose something (then this screen's own Back asks first).
    private var holdsBack: Bool {
        busy != nil || discardQuestion != nil
    }

    var body: some View {
        Page {
            if draft.id == nil, let other = LogFood.dayToName(draft.day, today: today) {
                SavingToDay(other)
            }
            if let id = draft.id ?? draft.thumbFrom, let path = Photo.thumbURL(id: id, thumbV: draft.thumbV) {
                // A saved meal's photo, or the one a meal logged again copies (the page's `image: thumbUrl(meal)`).
                SavedMealPhoto(path: path)
            } else if let newPhoto {
                WholeMealPhoto(picture: newPhoto)
            }
            if let ai = draft.ai {
                aiCard(ai)
            }
            SlotChooser(slot: $draft.slot)
            Card {
                LabelledField(label: "Meal name") {
                    TextField("Meal name", text: $draft.title, prompt: Theme.placeholder("e.g. Lunch"))
                        .accessibilityLabel("Meal name")
                        .accessibilityIdentifier("meal-title")
                        .submitLabel(.done)
                        .focused($focus, equals: .title)
                }
                LabelledField(label: draft.noteLabel) {
                    TextField(draft.noteLabel, text: $draft.note, prompt: Theme.placeholder("e.g. large portion, cooked in butter"), axis: .vertical)
                        .lineLimit(3, reservesSpace: true)
                        .accessibilityLabel(draft.noteLabel)
                        .accessibilityIdentifier("meal-note")
                        .focused($focus, equals: .note)
                }
                if draft.canAskAgain {
                    FoodWeightField(weight: $draft.weight, unit: $draft.weightUnit, field: Field.weight, focus: $focus, id: "meal")
                    WideButton("Ask the AI again") { askAgain() }
                }
            }
            Card {
                ForEach($draft.items) { $item in
                    let index = draft.items.firstIndex { $0.id == item.id } ?? 0
                    if index > 0 {
                        Rectangle()
                            .fill(Theme.line)
                            .frame(height: 1)
                            .padding(.vertical, 2)
                    }
                    foodFields($item, index: index)
                }
                Button("+ Add a food") { draft.addFood() }
                    .foregroundStyle(Theme.brand)
                    .frame(minHeight: 44)
            }
            if draft.id != nil {
                WideButton(Again.logThisAgain) { logAgain() }
            }
        }
        // Pinned to the foot of the screen on the page's own colour, down through the home indicator's
        // strip, so no food shows beneath or around it; as an inset, it also lifts the end of the scroll,
        // so the last food scrolls clear of it.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            totals
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
                .background(Theme.background, ignoresSafeAreaEdges: .bottom)
        }
        .navigationTitle(draft.heading)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(holdsBack)
        .background { SwipeBackLock(locked: holdsBack) }
        // The tab bar would sit under the totals and Save, crowding the foods; the editor is a step on
        // the way back to Today, not a place to change tabs from.
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            // In the system Back's place while leaving would lose something; none while saving.
            if busy == nil, discardQuestion != nil {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        focus = nil
                        confirmingDiscard = true
                    } label: {
                        Image(systemName: "chevron.backward")
                    }
                    .accessibilityLabel("Back")
                    .accessibilityIdentifier("meal-back")
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focus = nil }
            }
        }
        .alert(discardQuestion ?? "", isPresented: $confirmingDiscard) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { today = Days.localDay(Date()) }
        }
    }

    // MARK: The fields

    /// `d.ai`: what the AI said of the photo, on an unsaved estimate.
    private func aiCard(_ ai: MealDraft.AINote) -> some View {
        Card {
            if ai.isFood {
                Text("AI confidence: \(ai.confidence)")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .overlay { Capsule().strokeBorder(Theme.line, lineWidth: 1) }
            } else {
                ErrorLine("The AI did not see food in this photo. You can type the meal in below.")
            }
            Text(ai.notes)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// One food: its name and Remove, its portion and weight, then kcal, protein, carbs and fat.
    private func foodFields(_ item: Binding<MealDraft.Item>, index: Int) -> some View {
        let id = item.wrappedValue.id
        let name = item.wrappedValue.name
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .bottom, spacing: 8) {
                LabelledField(label: "Food") {
                    TextField("Food", text: item.name, prompt: Theme.placeholder("Food"))
                        .accessibilityLabel("Food")
                        .accessibilityIdentifier("food-\(index)-name")
                        .focused($focus, equals: .food(id, .name))
                }
                Button("Remove") { draft.removeFood(id: id) }
                    .foregroundStyle(Theme.warn)
                    .frame(minHeight: 44)
                    .accessibilityLabel("Remove \(name.isEmpty ? "food" : name)")
            }
            HStack(alignment: .bottom, spacing: 8) {
                LabelledField(label: "Portion") {
                    TextField("Portion", text: item.portion, prompt: Theme.placeholder("e.g. 1 cup"))
                        .accessibilityLabel("Portion")
                        .focused($focus, equals: .food(id, .portion))
                }
                LabelledField(label: "Grams") {
                    numberField("Grams", item.grams, part: .grams, id: id, index: index)
                }
                .frame(width: 104)
            }
            HStack(alignment: .bottom, spacing: 8) {
                numberColumn("kcal", item.calories, part: .calories, id: id, index: index)
                numberColumn("Protein g", item.protein, part: .protein, id: id, index: index)
                numberColumn("Carbs g", item.carbs, part: .carbs, id: id, index: index)
                numberColumn("Fat g", item.fat, part: .fat, id: id, index: index)
            }
        }
    }

    /// One of the four numbers, a quarter of the row (`.nums` in public/style.css).
    private func numberColumn(_ label: String, _ text: Binding<String>, part: Part, id: UUID, index: Int) -> some View {
        LabelledField(label: label) {
            numberField(label, text, part: part, id: id, index: index)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }

    /// A number as typed, on the decimal keyboard: `type="number" inputmode="decimal"` on the page. It
    /// is read when it is used (`MealDraft.number`), as the page reads each with `num`.
    private func numberField(_ label: String, _ text: Binding<String>, part: Part, id: UUID, index: Int) -> some View {
        TextField(label, text: text, prompt: Text(""))
            .keyboardType(.decimalPad)
            .accessibilityLabel(label)
            .accessibilityIdentifier("food-\(index)-\(label)")
            .focused($focus, equals: .food(id, part))
    }

    // MARK: Ask again, Save and Delete

    /// `.card.totals`, kept at the foot of the screen: the totals, a refusal, Save, and Delete for a saved
    /// meal. Delete is hidden while the keyboard is up, so it is not pressed by mistake while typing, and
    /// asks before it deletes.
    private var totals: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let error {
                ErrorLine(error)
            }
            Text(draft.totalsLine)
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
            if !draft.weightNote.isEmpty {
                Text(draft.weightNote)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            PrimaryButton(draft.saveLabel) { save() }
            if draft.id != nil, focus == nil {
                DangerButton("Delete meal") {
                    guard busy == nil else { return }
                    focus = nil
                    confirmingDelete = true
                }
                // On the button, so iOS 26 points the question (a popover there, with no Cancel: a tap
                // outside it cancels) at the button that asked it.
                .confirmationDialog("Delete this meal?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                    Button("Delete", role: .destructive) { delete() }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("It cannot be undone.")
                }
            }
        }
        .padding(14)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("meal-totals")
    }

    /// "Ask the AI again": `askAgain` in `viewMeal`.
    private func askAgain() {
        guard busy == nil, let ask = draft.askAgain() else { return }
        focus = nil
        error = nil
        switch ask {
        case .refuse(let why):
            error = why
        case .send(let request):
            busy = "Estimating again…"
            Task {
                do {
                    let answer = try await withTimeInTheBackground("Estimate a meal again") { try await model.api.estimate(request) }
                    draft = draft.estimatedAgain(answer, to: request)
                } catch {
                    self.error = APIError.message(for: error)
                }
                busy = nil
            }
        }
    }

    private func save() {
        guard busy == nil else { return }
        focus = nil
        error = nil
        guard let body = draft.body() else {
            error = MealDraft.needsAFood
            return
        }
        let id = draft.id
        busy = "Saving…"
        Task {
            do {
                let saved = try await withTimeInTheBackground("Save a meal") { try await model.api.saveMeal(id: id, body) }
                busy = nil
                onFinished(saved.notice)
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }

    /// "Log this again in a different amount": the foods with a name, as they are here. With none named it
    /// does nothing, as on the page.
    private func logAgain() {
        guard busy == nil, let pick = AgainPick(editing: draft) else { return }
        focus = nil
        onLogAgain(pick)
    }

    private func delete() {
        guard busy == nil, let id = draft.id else { return }
        focus = nil
        error = nil
        busy = "Deleting…"
        Task {
            do {
                try await withTimeInTheBackground("Delete a meal") { try await model.api.deleteMeal(id: id) }
                busy = nil
                onFinished(nil)
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }
}
