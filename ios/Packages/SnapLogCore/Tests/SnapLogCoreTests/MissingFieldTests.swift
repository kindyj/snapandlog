import Testing
@testable import SnapLogCore

/// What each form says of an empty `required` field (`MissingField`).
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
        "Type a name.", "Type a password.", "Enter an email address", "Type the invite code.",
    ])
    #expect(empty.map { PasswordSignUpForm.Hold.empty($0).field } == empty)
    #expect(ForgotPassword.hold("")?.words == "Enter an email address")
}

@Test func theSecondHalfOfASignUpSaysWhatIsMissing() {
    #expect(GoogleSignUpForm.words(missing: .name) == "Type a name.")
    #expect(GoogleSignUpForm.words(missing: .code) == "Type the invite code.")
    #expect(AppleSignUpForm.words(missing: .code) == "Type the invite code.")
}

@Test func theEmailCardSaysWhatIsMissingUnderItsField() {
    #expect(EmailAddressForm.Hold.empty(.email).words == "Enter an email address")
    #expect(EmailAddressForm.Hold.empty(.password).words == "Type your password.")
    #expect(EmailAddressForm.Hold.empty(.password).field == .password)
    #expect(EmailAddressForm.Hold.notAnAddress.field == .email)
}

@Test func thePlanSaysWhatIsMissing() {
    let fields: [GoalForm.Field] = [.calorieGoal, .birthYear, .feet, .inches, .goalDay, .goalWeight, .startDay]
    #expect(fields.map { GoalForm.words(missing: $0) } == [
        "Type the calories a day.", "Type your birth year.", "Type your height in feet.",
        "Type the inches of your height, 0 if none.", "Type your goal weight.",
        "Choose the day to reach your goal weight by.", "Choose the day the plan starts.",
    ])
}
