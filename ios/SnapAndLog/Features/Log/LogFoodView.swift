import SnapLogCore
import SwiftUI
import UIKit

/// "Log a food": `viewCompose` in public/app.js, with its words. The part of the day; a photo, words, or
/// both, and the weight of the food, for the AI ("Estimate with AI"); or, without the AI, "Numbers". An
/// estimate opens the meal editor on it ("Check the estimate"), and Numbers on an empty meal ("New
/// meal"); either is saved there, on the day Today showed.
///
/// - An account the AI is not on for yet, or with no use left, is told why where the photo and words
///   would be (`LogFood.ai(for:)`), and Numbers stays.
/// - "Estimate with AI" is never greyed out: with nothing to send it puts the cursor in the words, and a
///   weight that is not one is said under the button, as the page does. While the estimate is out the
///   screen is covered, and neither Back nor a swipe leaves it, so it cannot be sent twice; iOS is asked
///   to keep the app running until the answer comes, should the person switch apps meanwhile
///   (`withTimeInTheBackground`). A refusal is shown in the server's words, with everything entered kept.
/// - The unit of weight is remembered on this phone (`FoodWeight.unitKey`), as the page remembers it in
///   the browser.
/// - When the day the meal will be saved to is not the phone's today ("Log a food" pressed on another
///   day, or this screen left open overnight), the screen says which day (`SavingToDay`).
///
/// Barcode opens "Scan a barcode" over this screen, for this day and the part of the day pressed here
/// (`BarcodeView`), and Label the same screen on the nutrition label for a food with no barcode, offered
/// whatever the AI's state, as the page offers it (the label can be typed in). Again opens "Log a meal
/// again" (`AgainListView`).
struct LogFoodView: View {
    /// The day the meal goes on: the one Today showed.
    let day: String
    /// Opens the meal editor on this draft, in this screen's place.
    let openEditor: (MealDraft) -> Void
    /// Opens "Scan a barcode" over this screen, for this part of the day.
    let openBarcode: (String?) -> Void
    /// Opens the nutrition label for a food with no barcode over this screen, for this part of the day.
    let openLabel: (String?) -> Void
    /// Opens "Log a meal again" over this screen, for this part of the day.
    let openAgain: (String?) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    /// The phone's date, looked at again each time the app comes to the front.
    @State private var today = Days.localDay(Date())
    @State private var slot: String?
    @State private var photo: ShrunkPhoto?
    /// `photo`'s AI copy, read once, for the preview.
    @State private var preview: UIImage?
    @State private var words = ""
    @State private var weight = ""
    @State private var unit = FoodWeight.savedUnit(UserDefaults.standard.string(forKey: FoodWeight.unitKey))
    @State private var error: String?
    /// What the overlay says while a request is out; nil when none is.
    @State private var busy: String?
    @FocusState private var focus: Field?
    @Environment(\.dynamicTypeSize) private var typeSize

    nonisolated enum Field: Hashable {
        case words, weight
    }

    /// `slot` is the part of the day pressed on the way in ("+ Add" on a part), or nil for the one the
    /// clock says (`beginEntry` in public/app.js).
    init(
        day: String, slot: String?, openEditor: @escaping (MealDraft) -> Void, openBarcode: @escaping (String?) -> Void,
        openLabel: @escaping (String?) -> Void, openAgain: @escaping (String?) -> Void
    ) {
        self.day = day
        _slot = State(initialValue: slot ?? Slots.slotForTime(Date()))
        self.openEditor = openEditor
        self.openBarcode = openBarcode
        self.openLabel = openLabel
        self.openAgain = openAgain
    }

    private var offer: LogFood.AI {
        model.user.map(LogFood.ai(for:)) ?? .estimate(leftLine: nil)
    }

    /// The photo, the words and "Estimate with AI" are offered: no notice is shown instead.
    private var aiOffered: Bool {
        if case .estimate = offer { return true }
        return false
    }

    /// The line under "Estimate with AI": what is left, or nil when only the daily cap applies.
    private var leftLine: String? {
        if case .estimate(let line) = offer { return line }
        return nil
    }

    var body: some View {
        Page {
            if let other = LogFood.dayToName(day, today: today) {
                SavingToDay(other)
            }
            SlotChooser(slot: $slot)
            switch offer {
            case .needsEmail, .out:
                AINotice(offer: offer)
            case .estimate:
                photoSection
                wordsCard
            }
            Text("Or without the AI")
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity)
                .padding(.top, 4)
            // The page's `.routes` row, in its order: one row where the four fit, else two by two (not
            // three and one), as the page puts them on a phone, else one under the other. Fitting means
            // every word on one line at an equal width (`EqualWidthRow`).
            ViewThatFits(in: .horizontal) {
                EqualWidthRow { barcodeRoute; labelRoute; againRoute; numbersRoute }
                VStack(spacing: 12) {
                    EqualWidthRow { barcodeRoute; labelRoute }
                    EqualWidthRow { againRoute; numbersRoute }
                }
                VStack(spacing: 12) { barcodeRoute; labelRoute; againRoute; numbersRoute }
            }
            if barInPage {
                composeBar
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !barInPage {
                composeBar
            }
        }
        .navigationTitle("Log a food")
        .navigationBarTitleDisplayMode(.inline)
        // While the estimate is out, nothing leaves the screen: not Back, not a swipe.
        .navigationBarBackButtonHidden(busy != nil)
        .background { SwipeBackLock(locked: busy != nil) }
        // A step on the way to the editor, as the editor is: the tab bar would crowd the button.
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
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { today = Days.localDay(Date()) }
        }
    }

    // MARK: The photo and the words

    /// `.photoset`: the target while there is no photo; the photo, whole, once there is, with a way to
    /// replace it and to remove it.
    @ViewBuilder private var photoSection: some View {
        if let preview {
            VStack(spacing: 10) {
                Image(uiImage: preview)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                    .frame(maxWidth: .infinity, maxHeight: 320)
                    .accessibilityLabel("Photo of the meal")
                    .accessibilityIdentifier("log-photo")
                // The page's row: "Change photo" takes the room, "Remove" is as wide as its word.
                HStack(spacing: 8) {
                    PhotoPicker { picked($0) } label: {
                        PhotoRowButton("Change photo", ink: Theme.ink, wide: true)
                    }
                    Button { removePhoto() } label: {
                        PhotoRowButton("Remove", ink: Theme.warn, wide: false)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove the photo")
                }
                // The two are one height, the taller one's, and no taller.
                .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            // `.phototarget`: the whole target is the button, with a dashed line around it.
            PhotoPicker { picked($0) } label: {
                VStack(spacing: 8) {
                    Image(systemName: "camera")
                        .font(.system(size: 40, weight: .light))
                        .foregroundStyle(Theme.brand)
                        .accessibilityHidden(true)
                    Text("Take or choose a photo")
                        .fontWeight(.bold)
                        .foregroundStyle(Theme.ink)
                    Text("The whole plate, from above if you can")
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                }
                .multilineTextAlignment(.center)
                .padding(16)
                .frame(maxWidth: .infinity, minHeight: 200)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay {
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(Theme.muted, style: StrokeStyle(lineWidth: 2, dash: [7, 5]))
                }
                .contentShape(RoundedRectangle(cornerRadius: 16))
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var wordsCard: some View {
        Card {
            LabelledField(label: "Take a photo, describe the meal in words, or both") {
                TextField(
                    "Take a photo, describe the meal in words, or both", text: $words,
                    prompt: Text("What it is, how much, how it was cooked, what you left on the plate…"), axis: .vertical
                )
                .lineLimit(2...6)
                .accessibilityLabel("Take a photo, describe the meal in words, or both")
                .accessibilityIdentifier("log-words")
                .focused($focus, equals: .words)
            }
            weightField
        }
    }

    /// `weightField`: the weight as typed, its unit, and the line saying what will be sent or why not.
    /// Changing the unit keeps the number as typed: the person is correcting the unit, not the amount.
    private var weightField: some View {
        // Side by side the menu's "oz (ounces)" is squeezed to a few letters a line at the accessibility
        // text sizes and runs out of the box, so there the field and the menu stack, as the amount row does
        // (ProductAmountView). `fixedSize` lets the box take the height its content needs.
        let row = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        return VStack(alignment: .leading, spacing: 6) {
            LabelledField(label: "Weight of the food, without the plate (optional)") {
                row {
                    TextField("Weight of the food, without the plate (optional)", text: $weight, prompt: Text("e.g. 350"))
                        .keyboardType(.decimalPad)
                        .accessibilityLabel("Weight of the food, without the plate (optional)")
                        .accessibilityIdentifier("log-weight")
                        .focused($focus, equals: .weight)
                    unitMenu
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if let line = FoodWeight.fieldLine(weight, unit: unit) {
                if line.isError {
                    ErrorLine(line.text)
                } else {
                    Text(line.text)
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                }
            }
        }
    }

    /// How a unit is written: "oz (ounces)".
    private func unitText(_ id: String) -> String {
        FoodWeight.units.first { $0.id == id }.map { "\($0.id) (\($0.name))" } ?? id
    }

    /// The unit's menu. At the accessibility text sizes a menu `Picker` draws "oz (ounces)" on two lines but
    /// reports the height of one, so its second line is cut off by the box. There the menu is a `Menu` whose
    /// label may take as many lines as it needs; its choices are the same picker. A `Menu` does not say what
    /// is chosen to VoiceOver as the `Picker` does, so it says it as its value.
    private var unitMenu: some View {
        unitControl
            .tint(Theme.ink)
            .accessibilityIdentifier("log-unit")
            .onChange(of: unit) { _, chosen in
                UserDefaults.standard.set(chosen, forKey: FoodWeight.unitKey)
            }
    }

    @ViewBuilder private var unitControl: some View {
        let choices = Picker("Unit of weight", selection: $unit) {
            ForEach(FoodWeight.units, id: \.id) { unit in
                Text(unitText(unit.id)).tag(unit.id)
            }
        }
        if typeSize.isAccessibilitySize {
            Menu {
                choices
            } label: {
                HStack(spacing: 8) {
                    Text(unitText(unit))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.footnote)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityLabel("Unit of weight")
            .accessibilityValue(unitText(unit))
        } else {
            choices.pickerStyle(.menu)
        }
    }

    // The ways to log without the AI, in the page's order: Barcode, Label, Again, then Numbers.

    private var barcodeRoute: some View {
        WideButton("Barcode") { barcode() }
            .accessibilityLabel("Barcode: scan a packaged food")
    }

    private var labelRoute: some View {
        WideButton("Label") { label() }
            .accessibilityLabel("Label: read a Nutrition Facts label from a photo")
    }

    /// "Again": the list of past meals over this screen, which keeps its photo and words for Back.
    private var againRoute: some View {
        WideButton(Again.againButton) {
            guard busy == nil else { return }
            focus = nil
            openAgain(slot)
        }
        .accessibilityLabel(Again.againLabel)
    }

    private var numbersRoute: some View {
        WideButton("Numbers") { numbers() }
            .accessibilityLabel("Numbers: enter the numbers myself")
    }

    // MARK: The foot of the screen

    /// At the accessibility text sizes the bar is not pinned at the foot but comes at the end of the page,
    /// after the ways in, where the page's sticky `.composebar` comes when its page is scrolled to the end.
    /// Pinned at AccessibilityXXXL, it took about two fifths of the screen, and the ways in could not be
    /// scrolled clear of it.
    private var barInPage: Bool {
        typeSize.isAccessibilitySize
    }

    /// `.composebar`: a refusal, "Estimate with AI" and what is left, at the foot of the screen on the
    /// page's own colour, or at the end of the page (`barInPage`), where the page's column gives it its
    /// margins. With the AI locked only a refusal is shown there, if any.
    @ViewBuilder private var composeBar: some View {
        if aiOffered || error != nil {
            VStack(spacing: 8) {
                if let error {
                    ErrorLine(error)
                }
                if aiOffered {
                    PrimaryButton("Estimate with AI") { estimate() }
                    if let leftLine {
                        Text(leftLine)
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                    }
                }
            }
            .padding(.horizontal, barInPage ? 0 : 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(Theme.background, ignoresSafeAreaEdges: .bottom)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("log-composebar")
        }
    }

    // MARK: Actions

    private func picked(_ outcome: Result<ShrunkPhoto, PhotoProblem>) {
        switch outcome {
        case .success(let shrunk):
            photo = shrunk
            preview = UIImage(data: shrunk.forAI.data)
            error = nil
        case .failure(let problem):
            error = problem.message
        }
    }

    private func removePhoto() {
        photo = nil
        preview = nil
    }

    /// `sendToAi`: the photo's AI copy, the words as typed and the weight in grams. The editor then opens
    /// on the estimate, with the photo's small copy to keep with the meal.
    private func estimate() {
        guard busy == nil else { return }
        error = nil
        guard LogFood.canEstimate(hasPhoto: photo != nil, words: words) else {
            focus = .words
            return
        }
        focus = nil
        let grams: Double?
        switch FoodWeight.weightInGrams(weight, unit: unit) {
        case .error(let why)?:
            error = why
            return
        case .grams(let sent)?:
            grams = sent
        case nil:
            grams = nil
        }
        let request = EstimateRequest(image: photo?.forAI.dataURL, note: words, weightG: grams)
        let thumb = photo?.thumbnail.dataURL
        let (day, slot, note) = (day, slot, words)
        busy = "Estimating your meal…"
        Task {
            do {
                let answer = try await withTimeInTheBackground("Estimate a meal") { try await model.api.estimate(request) }
                busy = nil
                openEditor(MealDraft(estimate: answer, day: day, slot: slot, thumb: thumb, note: note, weightG: grams))
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }

    /// "Barcode": the scan screen over this one, which keeps its photo and words for Back.
    private func barcode() {
        guard busy == nil else { return }
        focus = nil
        openBarcode(slot)
    }

    /// "Label": the nutrition label over this screen, which keeps its photo and words for Back.
    private func label() {
        guard busy == nil else { return }
        focus = nil
        openLabel(slot)
    }

    /// "Numbers": the editor on an empty meal, with the words as its note. A photo chosen is not kept.
    private func numbers() {
        guard busy == nil else { return }
        openEditor(MealDraft.numbers(day: day, slot: slot, note: words))
    }
}
