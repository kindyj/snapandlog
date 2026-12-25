/// What is said when a form is held back by an empty field. On the website a `required` field gets
/// Safari's own bubble ("Fill out this field"), which names no field and which the app has not got, and
/// an amount or the words for the AI left empty grey the button out; the app says its own, in the voice
/// of "Type a name, or try again." (server/app-helpers.js). Each form picks its sentence beside its
/// check; the app shows it under the field that is empty and has VoiceOver say it. A name of spaces
/// alone is sent, and the server answers, except in three places: in Settings' name and the food's name
/// on "Use up what's left" it counts as empty, and on "Check the label" with no barcode the app refuses
/// it itself, "Name the product."
public enum MissingField {
    public static let name = "Type a name."
    public static let yourName = "Type your name."
    public static let newPassword = "Type a password."
    public static let yourPassword = "Type your password."
    public static let inviteCode = "Type the invite code."
    public static let email = "Type your email address."
    public static let weight = "Type your weight."
    public static let calorieGoal = "Type the calories a day."
    public static let birthYear = "Type your birth year."
    public static let feet = "Type your height in feet."
    public static let inches = "Type the inches of your height, 0 if none."
    public static let goalWeight = "Type your goal weight."
    public static let goalDay = "Choose the day to reach your goal weight by."
    public static let startDay = "Choose the day the plan starts."
    public static let dateDay = "Choose a day."
    public static let waist = "Type your waist size."
    public static let weightThen = "Type what you weighed then."
    public static let calories = "Type the calories."
    public static let protein = "Type the protein."
    public static let carbs = "Type the carbs."
    public static let fat = "Type the fat."
    public static let caloriesToUse = "Type the calories to use."
    public static let food = "Type a food."
    public static let grams = "Type the grams."
    public static let barcodeNumber = "Type the number under the barcode."
    public static let amountEaten = "Type how much you ate."
    public static let amountHad = "Type how much you had."
    public static let weightNow = "Type the weight in grams."
    /// The Log screen's, where words or a photo will do.
    public static let meal = "Type what the meal was, or add a photo."
    public static func servingSize(unit: String) -> String {
        "Type the \(unit == "ml" ? "millilitres" : "grams") in one serving."
    }
}
