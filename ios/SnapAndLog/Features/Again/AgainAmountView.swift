import SnapLogCore
import SwiftUI

/// "Log it again": `viewAgainAmount` in public/app.js, with its words. The meal picked from the list, or
/// from the editor's "Log this again in a different amount", at an amount typed: its new weight in grams
/// when every food in it has a weight (`AgainPick.total`), otherwise a share of last time (1 the same, 0.5
/// half). The calories, the macros and each food at that amount follow each keystroke (`AgainPick.scaled`).
///
/// - "Add it to today" saves the meal (POST /api/meals, `AgainPick.body`) on the day Today showed, with the
///   photo copied from the meal picked (`thumb_from`), behind "Saving…", with iOS asked for time to finish;
///   then Today, which loads the day again and says when photos were taken off to make room. A refusal is
///   said above the part of the day, in the server's words.
/// - "Change the foods first" opens the editor on a new meal of those foods, in place of every screen over
///   Today (`AgainPick.draft`), with the photo shown and copied when it is saved.
/// - With no amount, neither sends anything: what to type or what is wrong is said under the field
///   (`AgainPick.words(held:)`) and the cursor goes there, where the page greys both out.
/// - While saving, neither Back nor a swipe leaves the screen, and the tab bar is hidden, so nothing can
///   replace the screen before the answer comes.
struct AgainAmountView: View {
    let pick: AgainPick
    /// The day the meal goes on: the one Today showed.
    let day: String
    /// Opens the editor on this draft, in place of the screens over Today.
    let openEditor: (MealDraft) -> Void
    /// Called once the meal is saved, with what Today then says (`MealSaved.notice`).
    let onAdded: (String?) -> Void

    @Environment(AppModel.self) private var model
    /// The field as typed; read with a lone comma as the decimal point (`MealDraft.number`).
    @State private var amount: String
    @State private var selection: TextSelection?
    @State private var slot: String?
    @State private var error: String?
    /// What a button says under the field with no amount.
    @State private var held: Held<Missing>?
    /// What the overlay says while the meal is saved; nil when nothing is out.
    @State private var busy: String?
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 52

    private nonisolated enum Missing: Hashable {
        case amount
    }

    /// `slot` is the part of the day to start at: the Log screen's, or the clock's when nil.
    init(pick: AgainPick, day: String, slot: String?, openEditor: @escaping (MealDraft) -> Void, onAdded: @escaping (String?) -> Void) {
        self.pick = pick
        self.day = day
        self.openEditor = openEditor
        self.onAdded = onAdded
        _amount = State(initialValue: pick.startAmount)
        _slot = State(initialValue: slot ?? Slots.slotForTime(Date()))
    }

    var body: some View {
        let foods = pick.scaled(amount)
        Page {
            Card {
                Text(pick.title)
                    .font(.title2.bold())
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(pick.lastTime(wholeNumber))
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("again-last-time")
            }
            Card {
                LabelledField(label: pick.amountLabel) {
                    // No placeholder, as the page's field has none: the name is above it.
                    TextField(text: $amount, selection: $selection, prompt: Text(verbatim: "")) {
                        Text(pick.amountLabel)
                    }
                    .keyboardType(.decimalPad)
                    .accessibilityLabel(pick.amountLabel)
                    .accessibilityIdentifier("again-amount")
                    .focused($focused)
                }
                HeldLine(held, at: .amount)
                if let foods {
                    Text("\(Text(wholeNumber(Nutrients.totals(foods).calories)).font(.system(size: bigSize, weight: .bold)).foregroundStyle(Theme.ink))\(Text(" kcal").font(.title3).foregroundStyle(Theme.muted))")
                        .accessibilityIdentifier("again-kcal")
                    Text(AgainPick.detail(foods))
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("again-detail")
                    ForEach(Array(foods.enumerated()), id: \.offset) { _, food in
                        FoodRow(food: food)
                    }
                } else if held == nil {
                    Text(pick.enterAmount)
                        .font(.title3)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("again-kcal")
                }
                if let error {
                    ErrorLine(error)
                }
                SlotChooser(slot: $slot)
                PrimaryButton(ProductAmount.addLabel(dayName: DayName.of(day, today: Days.localDay(Date())))) { add() }
                LinkButton(Again.changeFirst) { changeFirst() }
            }
        }
        .navigationTitle(Again.amountTitle)
        .navigationBarTitleDisplayMode(.inline)
        // While the meal is saved, nothing leaves the screen: not Back, not a swipe.
        .navigationBarBackButtonHidden(busy != nil)
        .background { SwipeBackLock(locked: busy != nil) }
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focused = false }
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        .onChange(of: amount) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        .onChange(of: focused) { _, now in
            guard now else { return }
            // The page's `onfocus: select()`. On the next turn of the main thread, once the field has put its
            // own cursor where it was tapped.
            Task { @MainActor in
                selection = TextSelection(range: amount.startIndex..<amount.endIndex)
            }
        }
    }

    /// "Add it to today": the meal at the amount, on the day, then Today. iOS is asked for time to finish
    /// should the person switch apps: tried again, it would add the meal twice.
    private func add() {
        guard busy == nil else { return }
        guard let foods = pick.scaled(amount) else {
            hold()
            return
        }
        focused = false
        error = nil
        let body = pick.body(foods, day: day, slot: slot ?? Slots.slotForTime(Date()))
        busy = "Saving…"
        Task {
            do {
                let saved = try await withTimeInTheBackground("Save a meal") { try await model.api.saveMeal(id: nil, body) }
                busy = nil
                onAdded(saved.notice)
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }

    /// Says under the field why there is no amount, and puts the cursor in it.
    private func hold() {
        held = Held(.amount, pick.words(held: amount))
        focused = true
    }

    /// "Change the foods first": the editor on a new meal of these foods, in this part of the day.
    private func changeFirst() {
        guard busy == nil else { return }
        guard let foods = pick.scaled(amount) else {
            hold()
            return
        }
        focused = false
        openEditor(pick.draft(foods, day: day, slot: slot))
    }
}

/// One food at the amount: its name and portion ("Chicken breast · 113 g"), and its calories, grouped as
/// the page's `toLocaleString` writes them.
private struct FoodRow: View {
    let food: AgainFood

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Group {
                if food.portion.isEmpty {
                    Text(food.name)
                } else {
                    Text("\(food.name)\(Text(" · \(food.portion)").font(.subheadline).foregroundStyle(Theme.muted))")
                }
            }
            .foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            Text("\(wholeNumber(food.calories ?? 0)) kcal")
                .foregroundStyle(Theme.ink)
                .fixedSize()
        }
        .accessibilityElement(children: .combine)
    }
}
