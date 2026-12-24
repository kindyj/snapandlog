import SwiftUI
import UIKit

/// The website's colours: the dark and the light set at the top of public/style.css, under the same names,
/// so the app looks like the site (test/appearance.test.js compares them). Which set is drawn follows the
/// choice in Settings, not the phone: `.preferredColorScheme` in SnapAndLogApp. A colour a view needs goes
/// here, with a value in both looks.
nonisolated enum Theme {
    /// --bg: behind everything, and inside a text field.
    static let background = colour(dark: 0x121512, light: 0xF5F6F3)
    /// --card
    static let card = colour(dark: 0x1C211D, light: 0xFFFFFF)
    /// --ink: text to be read.
    static let ink = colour(dark: 0xEDF1EC, light: 0x1B211D)
    /// --muted: labels and lines that say less.
    static let muted = colour(dark: 0x9AA59D, light: 0x667069)
    /// --line: the edge of a card, a field or a plain button.
    static let line = colour(dark: 0x2D342F, light: 0xDFE3DD)
    /// --brand: the main button, a link, a notice.
    static let brand = colour(dark: 0x3FAE76, light: 0x1F7A4D)
    /// --brand-ink: text on the brand colour.
    static let brandInk = colour(dark: 0x08130C, light: 0xFFFFFF)
    /// --warn: an error.
    static let warn = colour(dark: 0xEF8A72, light: 0xB3402A)
    /// A red action that is off: `button.danger:disabled` in public/style.css, `warn` at 80% over `track`.
    static let warnOff = warn.opacity(0.8)
    /// --track: the empty part of a bar.
    static let track = colour(dark: 0x2A312C, light: 0xE6EAE4)
    /// --next: the road's next row, a faint brand colour on the card.
    static let next = colour(dark: 0x213529, light: 0xF2F7F4)

    /// A field's placeholder: `::placeholder` in public/style.css. The system's own grey is too faint to read.
    static func placeholder(_ words: String) -> Text {
        Text(verbatim: words).foregroundStyle(muted)
    }

    /// A colour written as CSS writes it, 0xRRGGBB, in sRGB as CSS's are, for each look.
    private static func colour(dark: UInt32, light: UInt32) -> Color {
        Color(uiColor: UIColor { rgb($0.userInterfaceStyle == .light ? light : dark) })
    }

    private static func rgb(_ hex: UInt32) -> UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}
