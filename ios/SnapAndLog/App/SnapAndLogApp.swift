import SnapLogCore
import SwiftUI

@main
struct SnapAndLogApp: App {
    /// The one model above every screen, with the client the whole app uses (docs/ios.md, "The app's
    /// frame").
    @State private var model = AppModel(api: .live())

    /// Dark, whatever the phone is set to, until Light is chosen in Settings (`AppearanceCard`).
    @AppStorage(Appearance.key) private var appearance = Appearance.standard

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(\.photoLoader, model.photos)
                .tint(Theme.brand)
                // On the root, so it holds for the whole window: sheets, alerts and the system's own screens.
                .preferredColorScheme(appearance == .light ? .light : .dark)
        }
    }
}
