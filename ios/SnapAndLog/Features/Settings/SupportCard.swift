import SnapLogCore
import SwiftUI

/// Settings: "Contact support", `supportCard` in public/app.js, with its words (`SupportContact`). The
/// address is shown in full, so it can be written to from anywhere on a phone with no mail app.
struct SupportCard: View {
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
        }
    }
}
