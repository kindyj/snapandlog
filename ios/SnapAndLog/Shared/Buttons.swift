import SwiftUI

/// A button drawn as its label is, a little fainter while a finger is on it. For a button that can be disabled
/// and draws that itself: `.plain` fades a disabled button's label too, so with a fade of its own it was faded
/// twice, and its words could not be read.
struct AsDrawn: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// The screen's main action: `button.primary` in public/style.css, the whole width of its column. Disabled, it is
/// grey (`button.primary:disabled`), not faded as the other buttons are: its words faded with it could not be read.
struct PrimaryButton: View {
    private let title: String
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .fontWeight(.semibold)
                .foregroundStyle(isEnabled ? Theme.brandInk : Theme.muted)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(isEnabled ? Theme.brand : Theme.track, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(isEnabled ? Color.clear : Theme.line, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(AsDrawn())
    }
}

/// Any other action: `button.wide` in public/style.css, on the card's colour with a line around it.
struct WideButton: View {
    private let title: String
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(AsDrawn())
        // `button:disabled` in public/style.css.
        .opacity(isEnabled ? 1 : 0.5)
    }
}

/// An action that removes something: `button.danger.wide` in public/style.css, a `WideButton` whose
/// words are in the warning colour. Disabled, it keeps its red, a little greyed, on a grey fill
/// (`button.danger:disabled`): faded to half as a `WideButton` is, its words could not be read in the light look.
struct DangerButton: View {
    private let title: String
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .foregroundStyle(isEnabled ? Theme.warn : Theme.warnOff)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(isEnabled ? Theme.card : Theme.track, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(AsDrawn())
    }
}

/// An action in words alone: `button.link` in public/style.css, in the brand colour, the whole width of
/// its column and at least 44 points tall, so it is easy to tap.
struct LinkButton: View {
    private let title: String
    private let action: () -> Void

    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(title, action: action)
            .foregroundStyle(Theme.brand)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 44)
    }
}
