import SwiftUI

/// Has VoiceOver say why a form was not sent. A sentence drawn on the screen is not read by itself, and
/// the field the cursor goes to says nothing of it, so it is announced, ahead of that field's own words.
func sayToVoiceOver(_ words: String) {
    var spoken = AttributedString(words)
    spoken.accessibilitySpeechAnnouncementPriority = .high
    AccessibilityNotification.Announcement(spoken).post()
}

/// Brings the field named by `target` (its `.id`) to the middle of the page, then clears `target`. For a
/// form held back at a field that may be off the screen, the cursor perhaps already in it, so that
/// moving the cursor there would scroll nothing.
struct ScrollsToHeld<ID: Hashable>: ViewModifier {
    @Binding var target: ID?

    func body(content: Content) -> some View {
        ScrollViewReader { scroller in
            content.onChange(of: target) { _, next in
                guard let next else { return }
                withAnimation { scroller.scrollTo(next, anchor: .center) }
                target = nil
            }
        }
    }
}
