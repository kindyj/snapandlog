import SnapLogCore
import SwiftUI

/// Settings: dark or light, `appearanceCard` in public/app.js, with its words (`Appearance`). The choice is
/// kept on this phone and never sent to the server; `SnapAndLogApp` draws the whole app by it, so a tap
/// changes every screen at once. It is the phone's, not the account's: signing out leaves it.
struct AppearanceCard: View {
    @AppStorage(Appearance.key) private var chosen = Appearance.standard

    var body: some View {
        Card {
            Text(Appearance.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            HStack(spacing: 6) {
                ForEach(Appearance.allCases, id: \.self) { choice in
                    let on = choice == chosen
                    Button { chosen = choice } label: {
                        Text(choice.label)
                            .fontWeight(on ? .semibold : .regular)
                            .foregroundStyle(on ? Theme.brandInk : Theme.ink)
                            .padding(.horizontal, 6)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(on ? Theme.brand : Theme.card, in: RoundedRectangle(cornerRadius: 12))
                            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Theme.brand : Theme.line, lineWidth: 1) }
                            .contentShape(RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("appearance-\(choice.rawValue)")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Appearance.title)
            Text(Appearance.note)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
