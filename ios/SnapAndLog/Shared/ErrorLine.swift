import SwiftUI

/// A failure said under the fields or the action it is about: `.error` in public/style.css. Its text is
/// `APIError.message(for:)`, which is nil, and so shows nothing, for an answer thrown away.
struct ErrorLine: View {
    private let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .foregroundStyle(Theme.warn)
            .fixedSize(horizontal: false, vertical: true)
    }
}
