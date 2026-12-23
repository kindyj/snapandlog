/// What is said when a form is held back by an empty `required` field. On the website these are
/// Safari's own bubble ("Fill out this field"), which names no field and which the app has not got, so
/// the app says its own, in the voice of "Type a name, or try again." (server/app-helpers.js). Each
/// form picks its sentence beside its check; the app shows it where it shows that form's refusals and
/// has VoiceOver say it. A name of spaces alone is not empty: it is sent, and the server says what is
/// wrong with it.
public enum MissingField {
    public static let name = "Type a name."
    public static let yourName = "Type your name."
    public static let newPassword = "Type a password."
    public static let yourPassword = "Type your password."
    public static let inviteCode = "Type the invite code."
    /// The words a value that is not an address gets too.
    public static let email = EmailField.notAnAddress
    public static let weight = "Type your weight."
    public static let calorieGoal = "Type the calories a day."
    public static let birthYear = "Type your birth year."
    public static let feet = "Type your height in feet."
    public static let inches = "Type the inches of your height, 0 if none."
    public static let goalWeight = "Type your goal weight."
    public static let goalDay = "Choose the day to reach your goal weight by."
    public static let startDay = "Choose the day the plan starts."
}
