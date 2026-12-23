import Accessibility
import SnapLogCore
import SwiftUI
import UIKit

/// Settings: "Contact support", `supportCard` in public/app.js, with its words (`SupportContact`). The
/// address is shown in full, with a button that copies it, so it can be written to from anywhere on a
/// phone with no mail app, where the link opens nothing.
struct SupportCard: View {
    @State private var copied = false

    var body: some View {
        Card {
            Text(SupportContact.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            Text(SupportContact.line)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Link(SupportContact.address, destination: SupportContact.mailLink)
                .tint(Theme.brand)
                .accessibilityIdentifier("support-email")
            WideButton(copied ? SupportContact.copied : SupportContact.copy) {
                UIPasteboard.general.string = SupportContact.address
                copied = true
                AccessibilityNotification.Announcement(SupportContact.copied).post()
            }
            .accessibilityIdentifier("support-copy")
        }
    }
}
