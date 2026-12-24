/// How the app looks: dark, whatever the phone is set to, until the person chooses Light in Settings. The
/// "Appearance" card of public/app.js, with its words. The choice is kept on the phone and never sent to
/// the server. Tested on Linux in AppearanceTests.swift; test/appearance.test.js compares the words with
/// the page's.
public enum Appearance: String, CaseIterable, Sendable {
    case dark, light

    /// What the app starts in, and what a kept value that is neither choice reads as.
    public static let standard = Appearance.dark
    /// The key the page keeps the choice under in localStorage, and the app in UserDefaults.
    public static let key = "appearance"

    public static let title = "Appearance"
    public static let note = "Your choice is kept on this device only."

    public var label: String {
        switch self {
        case .dark: "Dark"
        case .light: "Light"
        }
    }
}
