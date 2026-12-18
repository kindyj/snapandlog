import SwiftUI

/// Covers the screen while something is under way, so nothing under it can be pressed, with what is
/// happening under the spinner: `.overlay` and `.spinner` in public/style.css, put up by `run()` in
/// public/app.js. Put it over a screen with `.overlay { if busy { BusyOverlay("Signing in…") } }`.
struct BusyOverlay: View {
    private let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
                .controlSize(.large)
                .tint(Theme.brand)
            if !text.isEmpty {
                Text(text)
                    .foregroundStyle(Theme.ink)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.opacity(0.85).ignoresSafeArea())
        .accessibilityElement(children: .combine)
    }
}
