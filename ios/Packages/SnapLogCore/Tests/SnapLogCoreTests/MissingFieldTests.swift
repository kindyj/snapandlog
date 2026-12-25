import Testing
@testable import SnapLogCore

/// What each form says of a field left empty (`MissingField`), and the amounts of one that is no amount.
@Test func signingInSaysWhichFieldIsEmpty() {
    var form = PasswordSignUpForm()
    #expect(form.signInHold() == .say("Type your name.", .name))
    form.name = "Pat"
    #expect(form.signInHold() == .say("Type your password.", .password))
    form.password = "short"
    #expect(form.signInHold() == nil, "signing in checks no length")
    // Spaces are sent, as the page sends them, and the server answers.
    form.name = " "
    #expect(form.signInHold() == nil)
}

@Test func makingAnAccountAndAskingForALinkSayWhatIsMissing() {
    let empty: [PasswordSignUpForm.Field] = [.name, .password, .email, .code]
    #expect(empty.map { PasswordSignUpForm.Hold.empty($0).words } == [
        "Type a name.", "Type a password.", "Type your email address.", "Type the invite code.",
    ])
    #expect(empty.map { PasswordSignUpForm.Hold.empty($0).field } == empty)
    #expect(ForgotPassword.hold("")?.words == "Type your email address.")
    #expect(ForgotPassword.hold("sam")?.words == "Enter an email address", "a bad address keeps Safari's words")
}

@Test func theSecondHalfOfASignUpSaysWhatIsMissing() {
    #expect(GoogleSignUpForm.words(missing: .name) == "Type a name.")
    #expect(GoogleSignUpForm.words(missing: .code) == "Type the invite code.")
    #expect(AppleSignUpForm.words(missing: .code) == "Type the invite code.")
}

@Test func theEmailCardSaysWhatIsMissingUnderItsField() {
    #expect(EmailAddressForm.Hold.empty(.email).words == "Type your email address.")
    #expect(EmailAddressForm.Hold.notAnAddress.words == "Enter an email address")
    #expect(EmailAddressForm.Hold.empty(.password).words == "Type your password.")
    #expect(EmailAddressForm.Hold.empty(.password).field == .password)
    #expect(EmailAddressForm.Hold.notAnAddress.field == .email)
}

@Test func thePlanSaysWhatIsMissing() {
    let fields: [GoalForm.Field] = [.calorieGoal, .birthYear, .feet, .inches, .goalDay, .goalWeight, .startDay]
    #expect(fields.map { GoalForm.words(missing: $0) } == [
        "Type the calories a day.", "Type your birth year.", "Type your height in feet.",
        "Type the inches of your height, 0 if none.", "Choose the day to reach your goal weight by.",
        "Type your goal weight.", "Choose the day the plan starts.",
    ])
}

@Test func theNameTheDatesAndTheSizesSayWhatIsMissing() {
    #expect(AccountRenameForm.words(missing: .name) == "Type a name.")
    #expect(AccountRenameForm.words(missing: .password) == "Type your password.")
    #expect(SpecialDateForm.words(missing: .name) == "Type a name.")
    #expect(SpecialDateForm.words(missing: .day) == "Choose a day.")
    #expect(SizeForm.words(missing: .size) == "Type your waist size.")
    #expect(SizeForm.words(missing: .weight) == "Type what you weighed then.")
}

@Test func theNumbersOfAFoodSayWhatIsMissing() {
    let edit: [ProductEditForm.Field] = [.name, .kcal, .protein, .carbs, .fat]
    #expect(edit.map { ProductEditForm.words(missing: $0, unit: "g") } == [
        "Type a name.", "Type the calories.", "Type the protein.", "Type the carbs.", "Type the fat.",
    ])
    let label: [LabelForm.Field] = [.name, .servingAmount, .calories, .protein, .carbs, .fat]
    #expect(label.map { LabelForm.words(missing: $0, unit: "ml") } == [
        "Type a name.", "Type the millilitres in one serving.", "Type the calories.", "Type the protein.",
        "Type the carbs.", "Type the fat.",
    ])
    #expect(LabelForm.words(missing: .servingAmount, unit: "g") == "Type the grams in one serving.")
    let useUp: [UseUpDraft.Field] = [.caloriesToUse, .food, .name, .kcal, .grams]
    #expect(useUp.map { UseUpDraft.words(missing: $0) } == [
        "Type the calories to use.", "Type a food.", "Type a name.", "Type the calories.", "Type the grams.",
    ])
}

@Test func theTypedBarcodeAndTheLogScreensWords() {
    #expect(BarcodeScan.typed("") == .empty)
    #expect(MissingField.barcodeNumber == "Type the number under the barcode.")
    #expect(BarcodeScan.typed(" ") == .notANumber, "spaces are not called missing: the number is refused")
    #expect(!LogFood.canEstimate(hasPhoto: false, words: "  "))
    #expect(MissingField.meal == "Type what the meal was, or add a photo.")
}

@Test func anAmountEatenSaysWhatIsMissingOrWrong() {
    #expect(ProductAmount.words(held: Serving.Amount(mode: .grams, amount: "")) == "Type how much you ate.")
    #expect(ProductAmount.words(held: Serving.Amount(mode: .grams, amount: "  ")) == "Type how much you ate.")
    for none in ["0", "-1", "1..5"] {
        #expect(ProductAmount.words(held: Serving.Amount(mode: .grams, amount: none)) == "The amount must be a number above 0.")
    }
}

@Test func loggingAMealAgainSaysWhatIsMissingOrWrong() {
    func pick(grams: Double?) -> AgainPick {
        let food = AgainFood(name: "Rice", portion: "", grams: grams, calories: 130, proteinG: 3, carbsG: 28, fatG: 0)
        return AgainPick(id: 1, title: "Rice", foods: [food], thumbV: nil)
    }
    #expect(pick(grams: 100).words(held: "") == "Type the weight in grams.")
    #expect(pick(grams: 100).words(held: "0") == "The weight must be a number above 0.")
    #expect(pick(grams: nil).words(held: " ") == "Type how much you had.")
    #expect(pick(grams: nil).words(held: "0") == "The amount must be a number above 0.")
}

@Test func aFormWithoutItsRefusalIsTheSameForm() {
    var date = SpecialDateForm()
    let before = date.typed
    date.error = "Refused."
    #expect(date != before && date.typed == before)
    date.name = "Trip"
    #expect(date.typed != before)
}
