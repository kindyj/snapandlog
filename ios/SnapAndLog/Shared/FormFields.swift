import SwiftUI

/// A field of text in a form, its name above it (`LabelledField`), with no placeholder unless one is given,
/// as the page's fields have none but the few it names. The cursor is `focus` at `field`. Used by "Fix the
/// numbers" and the label's form ("Check the label").
struct FormTextField<Focus: Hashable>: View {
    private let label: String
    @Binding private var text: String
    private let field: Focus
    private let focus: FocusState<Focus?>.Binding
    private let id: String
    private let prompt: String

    init(_ label: String, text: Binding<String>, field: Focus, focus: FocusState<Focus?>.Binding, id: String, prompt: String = "") {
        self.label = label
        _text = text
        self.field = field
        self.focus = focus
        self.id = id
        self.prompt = prompt
    }

    var body: some View {
        LabelledField(label: label) {
            TextField(text: $text, prompt: Text(prompt)) {
                Text(label)
            }
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
            .focused(focus, equals: field)
        }
    }
}

/// A number field in a form (the page's `NUMBER_INPUT`): its name above it, the decimal keyboard, no
/// placeholder, and a selection its form sets to the whole of what it holds when it gains the cursor, as
/// the page's `onfocus: select()` does.
struct FormNumberField<Focus: Hashable>: View {
    private let label: String
    @Binding private var text: String
    @Binding private var selection: TextSelection?
    private let field: Focus
    private let focus: FocusState<Focus?>.Binding
    private let id: String
    private let centred: Bool

    init(
        _ label: String, text: Binding<String>, selection: Binding<TextSelection?>, field: Focus, focus: FocusState<Focus?>.Binding,
        id: String, centred: Bool
    ) {
        self.label = label
        _text = text
        _selection = selection
        self.field = field
        self.focus = focus
        self.id = id
        self.centred = centred
    }

    var body: some View {
        LabelledField(label: label) {
            TextField(text: $text, selection: $selection, prompt: Text(verbatim: "")) {
                Text(label)
            }
            .keyboardType(.decimalPad)
            .multilineTextAlignment(centred ? .center : .leading)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
            .focused(focus, equals: field)
        }
    }
}
