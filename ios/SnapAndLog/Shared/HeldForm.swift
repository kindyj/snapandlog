import SwiftUI

/// What holds a form back at an empty or refused field, shown under that field (`HeldLine`). Made when a
/// button is pressed, which has VoiceOver say it: a sentence drawn on the screen is not read by itself,
/// and the field the cursor goes to says nothing of it.
///
/// A form lets go of it once what it names changes, so that it never asks for what has been typed, or for
/// a field the form no longer has: `.onChange(of: form) { held = nil }`. A server's refusal is not held
/// here, and stays as each form keeps it until a field holds the form back, when `dropsRefusal` takes it
/// away.
struct Held<Field: Hashable>: Equatable {
    let field: Field
    let words: String
    /// New at every press, so that the same sentence is brought into sight again.
    let press = UUID()

    init(_ field: Field, _ words: String) {
        self.field = field
        self.words = words
        var spoken = AttributedString(words)
        // Ahead of the words of the field the cursor is moving to.
        spoken.accessibilitySpeechAnnouncementPriority = .high
        AccessibilityNotification.Announcement(spoken).post()
    }
}

/// The sentence of `held`, at its field and nowhere else. It asks the page to bring it into sight
/// (`BringsHeldIntoSight`), since the button pressed may be far from the field, the cursor perhaps
/// already in it.
struct HeldLine<Field: Hashable>: View {
    private let held: Held<Field>?
    private let field: Field

    init(_ held: Held<Field>?, at field: Field) {
        self.held = held
        self.field = field
    }

    var body: some View {
        if let held, held.field == field {
            ErrorLine(held.words)
                .id(held.press)
                .preference(key: HeldInSight.self, value: held.press)
        }
    }
}

extension View {
    /// What was refused before goes once a field holds the form back, so that the two are never said
    /// together, except where `drop` keeps it: on Weight while its log has never loaded, what the top row
    /// says stays, and "Try again" with it. `drop` is given the field, where a screen has more than one
    /// refusal. A form that keeps the refusal in the form itself lets go of `held` by its `typed`, or
    /// dropping it would read as typing.
    func dropsRefusal<Field: Hashable>(for held: Held<Field>?, _ drop: @escaping (Field) -> Void) -> some View {
        onChange(of: held?.press) {
            if let held { drop(held.field) }
        }
    }
}

/// The `HeldLine` on the page now.
private nonisolated struct HeldInSight: PreferenceKey {
    static let defaultValue: UUID? = nil

    static func reduce(value: inout UUID?, nextValue: () -> UUID?) {
        value = nextValue() ?? value
    }
}

/// Scrolls a page to the middle of the `HeldLine` that has just appeared on it. `Page` does this for every
/// screen, so a form has nothing to wire.
struct BringsHeldIntoSight: ViewModifier {
    @State private var press: UUID?

    func body(content: Content) -> some View {
        ScrollViewReader { scroller in
            content
                .onPreferenceChange(HeldInSight.self) { next in
                    Task { @MainActor in press = next }
                }
                .onChange(of: press) { _, next in
                    guard let next else { return }
                    withAnimation { scroller.scrollTo(next, anchor: .center) }
                }
        }
    }
}
