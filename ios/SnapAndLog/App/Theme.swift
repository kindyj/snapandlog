import SwiftUI

/// The website's colours: the dark set at the top of public/style.css (`prefers-color-scheme: dark`),
/// under the same names, so the app looks like the site. The app is dark only for now, as
/// `.preferredColorScheme(.dark)` in SnapAndLogApp says; the light set comes with the light choice
/// (#226).
nonisolated enum Theme {
    /// --bg: behind everything, and inside a text field.
    static let background = rgb(0x121512)
    /// --card
    static let card = rgb(0x1C211D)
    /// --ink: text to be read.
    static let ink = rgb(0xEDF1EC)
    /// --muted: labels and lines that say less.
    static let muted = rgb(0x9AA59D)
    /// --line: the edge of a card, a field or a plain button.
    static let line = rgb(0x2D342F)
    /// --brand: the main button, a link, a notice.
    static let brand = rgb(0x3FAE76)
    /// --brand-ink: text on the brand colour.
    static let brandInk = rgb(0x08130C)
    /// --warn: an error.
    static let warn = rgb(0xEF8A72)
    /// --track: the empty part of a bar.
    static let track = rgb(0x2A312C)

    /// A colour written as CSS writes it, 0xRRGGBB, in sRGB as CSS's are.
    private static func rgb(_ hex: UInt32) -> Color {
        Color(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
