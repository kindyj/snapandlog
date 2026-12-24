import SwiftUI

/// The privacy policy, the consumer health data privacy policy, the terms of use (#141) and the support
/// page, each its own link, as `legalLinks()` in public/app.js shows them wherever personal information is asked for:
/// Washington's law wants the health policy as a separate, distinct link. Each opens in Safari.
struct LegalLinks: View {
    var body: some View {
        Text("[Privacy policy](https://snapandlog.com/privacy) · [Consumer health data privacy policy](https://snapandlog.com/health-data) · [Terms of use](https://snapandlog.com/terms) · [Support](https://snapandlog.com/support)")
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
    }
}
